"""Read containers — without deciding anything about what is inside them.

CONFIDENTIAL. Patent application in preparation.

A container is a file the user selects that is really *many* documents: a
`.zip`, an Outlook `.pst`. The appliance's contract (§6.3) used to refuse them
outright, for a reason that has not changed and that this module is built
around:

    an archive holds an unknown set of documents, and every one of them needs
    its own classification decision. Silently unpacking an archive and filing
    everything inside it at the classification the user chose for the archive
    is exactly the kind of decision this product must never make.

So this module does not unpack a container into an ingest. It **enumerates**
one, and every member it finds becomes an ordinary row that a human classifies
like any other document. Nothing here assigns a classification, infers one, or
carries one down from the container. The container's own classification is not
a thing that exists.

WHAT THIS IS NOT
----------------
Not a parser. Docling remains the only parser. A reader here does exactly two
things — list what is inside, and hand back one member's bytes — and Docling
parses those bytes exactly as it would parse the same file selected directly.
`libpff` is a container format reader in the same sense `zipfile` is; neither
extracts text.

NOTHING REACHES THE DISK
------------------------
`read_member` returns bytes. There is no extract-to-temp step, and there must
never be one: a 2 GB mailbox exploded to a temp directory is precisely the
spill constraint 5 forbids. Members are read one at a time, parsed, and
dropped.

That has one consequence worth stating plainly, because it is a refusal and
not an oversight: **audio members are refused.** Docling's `AsrPipeline`
writes a `NamedTemporaryFile` when handed a `BytesIO` and writes nothing when
handed a `Path` — the whole reason audio is accepted at all (ADR-004). A
member has no path, so an audio member would spill. It falls back to the
appliance instead.
"""

from __future__ import annotations

import io
import os
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any, Callable, Iterator, Protocol

# --------------------------------------------------------------------------
# Limits
# --------------------------------------------------------------------------
#
# A container is attacker-controlled input in a way a document is not: one
# selected file decides how much work the client does. These are refusals, not
# truncations — silently enumerating the first N members of a mailbox would
# tell the user their batch was complete when it was not.

#: Most members one container may expand to. A real mailbox can exceed this;
#: the answer for one that does is to say so, not to process a prefix of it.
MAX_MEMBERS = 10_000

#: Largest single member, uncompressed. The appliance's own `max_file_bytes`
#: applies per member afterwards; this is the earlier guard that stops one
#: entry being read into memory at all.
MAX_MEMBER_BYTES = 512 * 1024 * 1024

#: Largest total expansion. Guards the zip bomb whose members are each
#: individually reasonable.
MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024

#: Compression ratio past which an archive is treated as hostile rather than
#: well-compressed. Text zips at roughly 3-5x; 42.zip is ~1e9.
MAX_COMPRESSION_RATIO = 500


class ContainerRefused(Exception):
    """This container will not be expanded, and why.

    Carries a message written for the end user, because it surfaces in the UI
    verbatim — same contract as ProfileRefused.
    """

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(reason)
        self.reason = reason
        self.message = message


@dataclass(frozen=True)
class Member:
    """One document inside a container.

    `entry` is an opaque handle the reader understands — a zip name, a PST
    node identifier. It is NEVER a filesystem path and must never be joined
    onto one: nothing here writes, so a traversal sequence in a member name is
    inert, and keeping it inert is the point.

    `name` is for display and for Docling's format detection. It is sanitised;
    `raw_name` keeps what the container actually said, because the appliance
    should record the truth even when the UI shows something tamer.
    """

    entry: str
    name: str
    raw_name: str
    size_bytes: int
    #: Why this member cannot be prepared locally, or None. A blocked member
    #: is NOT a dropped member: it still goes to the appliance, which parses
    #: it. Same rule as a failed parse.
    blocked: str | None = None
    #: Something incomplete about this member that the user must be told.
    #:
    #: Distinct from `blocked`: the member is sent normally and nothing failed.
    #: It records that part of what the container holds could NOT be seen — an
    #: attachment list the reader could not resolve, say. A member list that
    #: quietly omitted those would read as "this message had no attachments",
    #: which is a false negative in evidence rather than a missing feature.
    note: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "entry": self.entry,
            "name": self.name,
            "raw_name": self.raw_name,
            "size_bytes": self.size_bytes,
            "blocked": self.blocked,
            "note": self.note,
        }


# --------------------------------------------------------------------------
# What a member may be
# --------------------------------------------------------------------------

#: Formats that cannot be prepared from bytes, only from a path. See the
#: module docstring — this is the BytesIO spill, not a policy choice.
_STREAM_UNSAFE_SUFFIXES = frozenset(
    {".wav", ".mp3", ".m4a", ".aac", ".ogg", ".flac"}
)

#: Containers inside containers. Deliberately not recursed.
#:
#: Not a technical limit — one more level would be easy. It is the
#: classification argument again, one layer down: a nested archive multiplies
#: the set of documents a single user gesture commits to, and there is no
#: depth at which that stops being true. One level keeps the member list
#: something a human can actually read before classifying it.
_NESTED_CONTAINER_SUFFIXES = frozenset({".zip", ".pst", ".ost", ".7z", ".rar", ".tar"})


def _sanitise(raw: str) -> str:
    """Reduce a container-supplied name to a leaf with no path in it.

    Nothing here writes to disk, so this is not a traversal defence — it is a
    *display and provenance* one. The name travels to the appliance as a
    filename claim and to the UI as a row label, and `..\\..\\Windows\\
    System32\\warrant.pdf` is a lie in both places.
    """
    leaf = PurePosixPath(raw.replace("\\", "/")).name
    leaf = leaf.replace("\x00", "").strip()
    # Strip characters that are illegal in a Windows filename anyway, so the
    # name the appliance records is one that could be written back out.
    for bad in '<>:"|?*':
        leaf = leaf.replace(bad, "_")
    return leaf or "unnamed"


def _block_reason(name: str) -> str | None:
    """Why this member cannot be prepared locally, or None.

    Blocked is not dropped. Every reason here ends the same way — the member
    still goes to the appliance and the appliance parses it. This only decides
    what the *client* attempts.
    """
    suffix = Path(name).suffix.lower()

    if suffix in _STREAM_UNSAFE_SUFFIXES:
        # The one refusal that is about HOW a member is read rather than what
        # it is. A member has no path, and Docling's AsrPipeline only avoids
        # writing a temp file when it is given one. See ADR-004.
        return (
            "Audio inside a container can't be prepared on this computer "
            "without writing it to disk. The appliance will process it."
        )

    if suffix in _NESTED_CONTAINER_SUFFIXES:
        return (
            "This is another container. Extract it and select its contents "
            "so each document can be classified on its own."
        )

    # Everything the format registry already refuses — currently video —
    # refused here too, by asking it rather than by keeping a second list that
    # could disagree with the first.
    try:
        import extraction_profile

        extraction_profile.check_input(name)
    except Exception as e:  # noqa: BLE001 — InputRefused, or docling absent
        message = getattr(e, "message", None)
        if message:
            return str(message)
    return None


# --------------------------------------------------------------------------
# Readers
# --------------------------------------------------------------------------


class ContainerReader(Protocol):
    """List a container's members, and read one member's bytes.

    Deliberately narrow. A reader does not parse, does not classify, does not
    decide what is worth ingesting, and does not write.
    """

    def members(self) -> Iterator[Member]: ...

    def read(self, entry: str) -> bytes: ...

    def close(self) -> None: ...


class ZipReader:
    """`.zip`, via the standard library.

    Listing reads the central directory only — names and sizes, no member
    content — so expanding a selection stays cheap even for a large archive.
    """

    def __init__(self, path: str | os.PathLike[str]) -> None:
        try:
            self._zip = zipfile.ZipFile(path)
        except zipfile.BadZipFile as e:
            raise ContainerRefused(
                reason=f"not a readable zip: {e}",
                message="This archive could not be opened. It may be damaged.",
            ) from e

    def estimate_total(self) -> int:
        """Free: the central directory is already parsed."""
        return sum(1 for i in self._zip.infolist() if not i.is_dir())

    def name_of(self, entry: str) -> str | None:
        """Resolve an entry to its display name without a walk.

        A zip entry IS its name, so this is a direct lookup — no scan.
        """
        try:
            info = self._zip.getinfo(entry)
        except KeyError:
            return None
        return _sanitise(info.filename)

    def members(self) -> Iterator[Member]:
        infos = [i for i in self._zip.infolist() if not i.is_dir()]

        if len(infos) > MAX_MEMBERS:
            raise ContainerRefused(
                reason=f"{len(infos)} members exceeds MAX_MEMBERS",
                message=(
                    f"This archive holds {len(infos):,} files, more than "
                    f"Kuloko Prep will expand at once ({MAX_MEMBERS:,}). "
                    "Extract it and select a smaller set."
                ),
            )

        total = sum(i.file_size for i in infos)
        compressed = sum(i.compress_size for i in infos) or 1
        if total > MAX_TOTAL_BYTES or total / compressed > MAX_COMPRESSION_RATIO:
            # Both halves matter: a bomb can be small-but-absurdly-compressed
            # or merely enormous, and either would be read into memory a
            # member at a time until something died.
            raise ContainerRefused(
                reason=f"expansion {total}B from {compressed}B looks hostile",
                message=(
                    "This archive expands to far more data than its size "
                    "suggests and will not be opened."
                ),
            )

        for info in infos:
            if info.flag_bits & 0x1:
                # Encrypted. Prompting for a password is a whole workflow, and
                # one that would have the app holding a secret it has nowhere
                # to put.
                raise ContainerRefused(
                    reason="encrypted zip",
                    message=(
                        "This archive is password-protected. Extract it "
                        "yourself and select the files inside."
                    ),
                )
            name = _sanitise(info.filename)
            yield Member(
                entry=info.filename,
                name=name,
                raw_name=info.filename,
                size_bytes=info.file_size,
                blocked=_block_reason(name),
            )

    def read(self, entry: str) -> bytes:
        info = self._zip.getinfo(entry)
        if info.file_size > MAX_MEMBER_BYTES:
            raise ContainerRefused(
                reason=f"member {info.file_size}B exceeds MAX_MEMBER_BYTES",
                message="This item inside the archive is too large to prepare here.",
            )
        with self._zip.open(info) as handle:
            # Bounded read, not `.read()`. A crafted central directory can
            # understate a member's real size, and an unbounded read would
            # believe it right up until the allocator did not.
            data = handle.read(MAX_MEMBER_BYTES + 1)
        if len(data) > MAX_MEMBER_BYTES:
            raise ContainerRefused(
                reason="member exceeded its declared size",
                message="This item inside the archive is too large to prepare here.",
            )
        return data

    def close(self) -> None:
        self._zip.close()


class PstReader:
    """Outlook `.pst` / `.ost`, via libpff.

    Every message becomes one member, and every attachment becomes its own
    member alongside it — because an attachment is a document in its own right
    and may well warrant a different classification from the mail that carried
    it. Filing a warrant PDF at the classification of the covering email is
    the judgement §6.3 exists to prevent, one level down.

    Messages are reconstructed as RFC822 so Docling's EMAIL backend parses
    them exactly as it would a `.msg` or `.eml` selected directly. That keeps
    Docling the only parser: libpff reads the container format, nothing more.
    """

    def __init__(self, path: str | os.PathLike[str]) -> None:
        try:
            import pypff
        except ImportError as e:
            raise ContainerRefused(
                reason=f"libpff is not installed ({e})",
                message=(
                    "Kuloko Prep cannot open Outlook mailboxes on this "
                    "computer. Ask your administrator to reinstall it."
                ),
            ) from e

        self._pff = pypff.file()
        try:
            self._pff.open(str(path))
        except OSError as e:
            # "Damaged" was the only answer this gave, and on a real mailbox it
            # was the WRONG one. Outlook holds byte-range locks on an open PST,
            # so every read raced it — and the user was told their evidence was
            # corrupt when the fix was to close Outlook. A diagnosis that sends
            # someone to the wrong problem is worse than no diagnosis.
            detail = str(e).lower()
            if "lock" in detail or "another process" in detail or "being used" in detail:
                raise ContainerRefused(
                    reason=f"pst is locked by another process: {e}",
                    message=(
                        "This mailbox is open in another program — most likely "
                        "Outlook. Close it and try again."
                    ),
                ) from e
            raise ContainerRefused(
                reason=f"not a readable pst: {e}",
                message="This mailbox could not be opened. It may be damaged.",
            ) from e
        self._reset_state()

    def _reset_state(self) -> None:
        """Every field `members()` touches, in one place.

        Separate from `__init__` so tests that build a reader around a fake
        libpff handle cannot drift from it. They used to set these by hand,
        which meant adding `_names` broke two tests that had no business
        knowing about it.
        """
        # Populated by `members()` so `read()` can find a node again without
        # re-walking. Identifiers and sanitised names only — never bodies.
        self._index: dict[str, Any] = {}
        self._names: dict[str, str] = {}
        self._prepared = False

        # What this mailbox would not give up. Reported to the user rather
        # than logged and forgotten — see `warnings()`.
        self.unreadable_messages = 0
        self.unreadable_folders = 0
        self.messages_without_attachment_listing = 0
        self.diagnostics: list[str] = []

    # -- walking ----------------------------------------------------------

    def _walk(self, folder: Any, prefix: str = "") -> Iterator[tuple[str, Any]]:
        """Depth-first over folders, yielding (folder path, message).

        The folder path is provenance the investigator needs — "Inbox" and
        "Deleted Items" are not the same finding — and it is carried into the
        member name rather than being silently flattened.

        Every step is individually guarded. A real mailbox is not a clean data
        structure: libpff fails on nodes that other readers handle, and one
        unreadable folder must not cost the user the other twenty-nine.
        """
        try:
            sub_folders = folder.get_number_of_sub_folders()
        except Exception as e:  # noqa: BLE001
            self.unreadable_folders += 1
            _log_unreadable(self.diagnostics, f"subfolder count: {e}")
            sub_folders = 0

        for index in range(sub_folders):
            try:
                sub = folder.get_sub_folder(index)
                name = _sanitise(sub.get_name() or f"folder-{index}")
            except Exception as e:  # noqa: BLE001
                self.unreadable_folders += 1
                _log_unreadable(self.diagnostics, f"subfolder {index}: {e}")
                continue
            yield from self._walk(sub, f"{prefix}{name}/")

        try:
            sub_messages = folder.get_number_of_sub_messages()
        except Exception as e:  # noqa: BLE001
            self.unreadable_folders += 1
            _log_unreadable(self.diagnostics, f"message count: {e}")
            return

        for index in range(sub_messages):
            try:
                message = folder.get_sub_message(index)
            except Exception as e:  # noqa: BLE001
                self.unreadable_messages += 1
                _log_unreadable(self.diagnostics, f"message {index}: {e}")
                continue
            yield prefix, message

    def prepare(self) -> None:
        """Walk once, so every later `read` is a lookup rather than a scan.

        This is THE walk. It used to happen per member — once inside
        `read-member` and again inside `convert-member` — which on a
        2,556-message mailbox meant 5,238 walks of 5.4 s each. Doing it here,
        once per container, is what turns roughly eight hours into six seconds.

        `_names` is filled alongside `_index` so `name_of` needs no scan
        either. Both hold identifiers and sanitised names only — never a body.
        """
        if self._prepared:
            return
        self._prepared = True
        # Exhausting `members()` is what populates `_index` and `_names`. The
        # members themselves are discarded: the parent already has the listing
        # from `expand`, and holding 2,619 of them would be pure waste.
        for _ in self.members():
            pass

    def name_of(self, entry: str) -> str | None:
        self.prepare()
        return self._names.get(entry)

    def estimate_total(self) -> int | None:
        """How many messages this mailbox holds, by folder counts alone.

        Cheap in the way that matters: `get_number_of_sub_messages` reads the
        folder's own record, not its messages. On the real 38 MB mailbox this
        visits 30 folders and touches none of the 2,556 items.

        An ESTIMATE, and named one. Attachments become members too and are not
        counted here — they cannot be, without the per-message work this exists
        to avoid — so the final count runs slightly ahead of this total. The
        bar is clamped rather than allowed to exceed 100%, which is the honest
        way round: a walk that finishes early is better than one that promises
        a number it then overshoots.
        """
        total = 0

        def count(folder: Any) -> None:
            nonlocal total
            try:
                for i in range(folder.get_number_of_sub_folders()):
                    count(folder.get_sub_folder(i))
                total += folder.get_number_of_sub_messages()
            except Exception:  # noqa: BLE001
                # A folder that cannot be counted is one `members()` will also
                # fail on and report. Returning a slightly low total is not
                # worth failing the whole expansion over.
                pass

        try:
            count(self._pff.get_root_folder())
        except Exception:  # noqa: BLE001
            return None
        return total or None

    def warnings(self) -> list[str]:
        """What the user must be told about this listing's completeness.

        Called after `members()` has been exhausted. Worded for the end user
        and shown verbatim, because "the list you are looking at is not the
        whole mailbox" is not a detail to bury in a log.
        """
        out: list[str] = []
        if self.messages_without_attachment_listing:
            n = self.messages_without_attachment_listing
            out.append(
                f"Attachments could not be read for {n:,} message"
                f"{'' if n == 1 else 's'}. Those messages are listed and will "
                "be sent, but anything attached to them is not included."
            )
        if self.unreadable_messages:
            n = self.unreadable_messages
            out.append(
                f"{n:,} item{'' if n == 1 else 's'} in this mailbox could not "
                "be read at all and are not listed."
            )
        if self.unreadable_folders:
            n = self.unreadable_folders
            out.append(
                f"{n:,} folder{'' if n == 1 else 's'} could not be opened. "
                "Anything inside them is not listed."
            )
        return out

    def members(self) -> Iterator[Member]:
        root = self._pff.get_root_folder()
        count = 0
        for folder_path, message in self._walk(root):
            try:
                identifier = message.get_identifier()
                subject = _sanitise(message.get_subject() or "message")
            except Exception as e:  # noqa: BLE001
                # Not skippable in silence. A message this reader cannot even
                # name is a message the investigator will never know existed.
                self.unreadable_messages += 1
                _log_unreadable(self.diagnostics, f"message header: {e}")
                continue

            count += 1
            if count > MAX_MEMBERS:
                raise ContainerRefused(
                    reason=f"more than {MAX_MEMBERS} messages",
                    message=(
                        f"This mailbox holds more than {MAX_MEMBERS:,} items, "
                        "more than Kuloko Prep will expand at once. Export a "
                        "smaller set of folders and try again."
                    ),
                )

            entry = f"msg:{identifier}"
            self._index[entry] = message
            # Recorded during the ONE walk, so `name_of` is a lookup rather
            # than a scan. Without this every read fell back to "that item is
            # no longer available in this container".
            self._names[entry] = f"{subject}.eml"
            # The size the user sees must be the size of the DOCUMENT THAT
            # WILL BE SENT, not of one property of it. Reporting only the
            # plain-text body showed "0 B" against every HTML-only message —
            # which on a modern mailbox is most of them — and a row reading
            # 0 B next to "Ingested" invites the reasonable conclusion that
            # nothing was actually sent.
            size = 0
            try:
                body = message.get_plain_text_body()
                if not body:
                    body = message.get_html_body() or b""
                size += len(body)
            except Exception:  # noqa: BLE001
                pass
            try:
                size += len(message.get_transport_headers() or "")
            except Exception:  # noqa: BLE001
                pass

            # Attachments are enumerated BEFORE the message is yielded,
            # because whether that enumeration worked changes what the message
            # row has to say. Measured on a real 38 MB mailbox: 2,556 messages
            # all read cleanly, and 1,443 of them (56%) failed here —
            # libpff could not resolve their local descriptors. So this is the
            # common case, not the edge case.
            attachments: list[Member] = []
            attachments_listed = True
            try:
                for a_index in range(message.get_number_of_attachments()):
                    attachment = message.get_attachment(a_index)
                    a_name = _sanitise(_attachment_name(attachment, a_index))
                    a_entry = f"att:{identifier}:{a_index}"
                    self._index[a_entry] = attachment
                    self._names[a_entry] = a_name
                    attachments.append(
                        Member(
                            entry=a_entry,
                            name=a_name,
                            # Provenance matters more for an attachment than
                            # for anything else here: which message carried it
                            # is often the whole evidential point.
                            raw_name=f"{folder_path}{subject} :: {a_name}",
                            size_bytes=_attachment_size(attachment),
                            blocked=_block_reason(a_name),
                        )
                    )
            except Exception as e:  # noqa: BLE001
                attachments = []
                attachments_listed = False
                self.messages_without_attachment_listing += 1
                _log_unreadable(self.diagnostics, f"attachments: {e}")

            yield Member(
                entry=entry,
                name=f"{subject}.eml",
                raw_name=f"{folder_path}{subject}",
                size_bytes=size,
                blocked=None,
                # THE honest bit. The message itself is fine and will be
                # ingested; what this says is that if it carried attachments,
                # they are not in the list below it and will not be sent.
                #
                # Silence here would be the worst failure this module could
                # have: an investigator reading a complete-looking member list
                # would conclude the mailbox held no attachments, when in fact
                # the reader could not see them. An incomplete answer presented
                # as a complete one is not a limitation, it is a false
                # negative in evidence.
                note=None
                if attachments_listed
                else (
                    "Any attachments on this message could not be read and are "
                    "not listed. The message itself is unaffected."
                ),
            )
            yield from attachments

    def read(self, entry: str) -> bytes:
        node = self._index.get(entry)
        if node is None:
            raise ContainerRefused(
                reason=f"unknown member {entry!r}",
                message="That item is no longer available in this mailbox.",
            )
        if entry.startswith("att:"):
            size = _attachment_size(node)
            if size > MAX_MEMBER_BYTES:
                raise ContainerRefused(
                    reason=f"attachment {size}B exceeds MAX_MEMBER_BYTES",
                    message="This attachment is too large to prepare here.",
                )
            return node.read_buffer(size)
        return _as_rfc822(node)

    def close(self) -> None:
        self._pff.close()


# MAPI property tags carrying an attachment's filename, best first.
#
# `pypff.attachment` exposes NO name getter at all — not `get_name`, not
# `get_long_filename`, not `get_filename`. An earlier version of this function
# tried all three, caught the AttributeError each time, and fell back to
# `attachment-0` with no extension. The appliance then refused every one of
# them for having no type: on a real mailbox that silently dropped 124 KB
# invoice PDFs and reported them as an unsupported file type.
#
# The name is a MAPI property on the attachment's record sets, so that is
# where it has to be read from.
_ATTACH_LONG_FILENAME = 0x3707
_ATTACH_FILENAME = 0x3704  # the 8.3 name; a poor second, but a real one
_ATTACH_EXTENSION = 0x3703


def _attachment_property(attachment: Any, tag: int) -> str | None:
    """Read one MAPI string property off an attachment, or None."""
    try:
        sets = attachment.get_number_of_record_sets()
    except Exception:  # noqa: BLE001
        return None
    for set_index in range(sets):
        try:
            record_set = attachment.get_record_set(set_index)
            for entry_index in range(record_set.get_number_of_entries()):
                entry = record_set.get_entry(entry_index)
                if entry.get_entry_type() != tag:
                    continue
                value = entry.get_data_as_string()
                if value:
                    return str(value)
        except Exception:  # noqa: BLE001 — libpff raises broadly on absent properties
            continue
    return None


def _attachment_name(attachment: Any, index: int) -> str:
    """The attachment's real filename, or a synthetic one that keeps its type.

    The extension is what the appliance's `accepted_types` is matched against,
    so losing it does not merely produce an ugly label — it gets the document
    refused. Where the long filename is missing but the extension property is
    present, the two are recombined rather than dropping both.
    """
    for tag in (_ATTACH_LONG_FILENAME, _ATTACH_FILENAME):
        name = _attachment_property(attachment, tag)
        if name:
            return name

    # No name, but possibly still a type. `.pdf` is the difference between the
    # appliance accepting this document and refusing it.
    extension = _attachment_property(attachment, _ATTACH_EXTENSION) or ""
    if extension and not extension.startswith("."):
        extension = f".{extension}"
    return f"attachment-{index}{extension}"


def _attachment_size(attachment: Any) -> int:
    try:
        return int(attachment.get_size())
    except Exception:  # noqa: BLE001
        return 0


def _as_rfc822(message: Any) -> bytes:
    """Rebuild one PST message as an RFC822 document.

    `transport_headers` is the original header block as it arrived, so where
    it exists it is used verbatim rather than synthesised — the headers are
    evidence, and rewriting them would quietly change what the appliance
    ingests. Where it does not exist (a draft, an item that never traversed a
    mail server) a minimal header block is built from the properties libpff
    does expose, and the difference is visible in the output rather than
    papered over.
    """
    headers = message.get_transport_headers() or ""
    body = message.get_plain_text_body()
    if body is None:
        html = message.get_html_body()
        body = html if html is not None else b""
    if isinstance(body, bytes):
        body = body.decode("utf-8", errors="replace")

    if not headers:
        subject = message.get_subject() or ""
        sender = message.get_sender_name() or ""
        sent = message.get_client_submit_time()
        headers = (
            f"Subject: {subject}\r\n"
            f"From: {sender}\r\n"
            f"Date: {sent if sent else ''}\r\n"
            "X-Kuloko-Note: headers reconstructed; this item carried none\r\n"
        )
    if not headers.endswith("\r\n"):
        headers += "\r\n"
    return (headers + "\r\n" + body).encode("utf-8", errors="replace")


# --------------------------------------------------------------------------
# The registry
# --------------------------------------------------------------------------
#
# Same shape and same intent as extraction_profile.FORMAT_REGISTRY: adding a
# container type is one entry, and a type that is not here is simply not a
# container — it is an ordinary file the appliance will refuse or accept on
# its own terms.

CONTAINER_REGISTRY: dict[str, type] = {
    "zip": ZipReader,
    "pst": PstReader,
    "ost": PstReader,
}


def is_container(path: str | os.PathLike[str]) -> bool:
    return Path(path).suffix.lstrip(".").lower() in CONTAINER_REGISTRY


def open_container(path: str | os.PathLike[str]) -> ContainerReader:
    suffix = Path(path).suffix.lstrip(".").lower()
    reader = CONTAINER_REGISTRY.get(suffix)
    if reader is None:
        raise ContainerRefused(
            reason=f"{suffix!r} is not a container this client expands",
            message="Kuloko Prep cannot open this kind of archive.",
        )
    return reader(path)


#: How many distinct failures to keep for the log. Diagnostics name a failure
#: mode, never a subject, a sender or a body — same rule as the sidecar's
#: stderr. Capped because a mailbox can fail thousands of times identically.
MAX_DIAGNOSTICS = 20


def _log_unreadable(diagnostics: list[str], detail: str) -> None:
    """Record a failure mode once.

    Deduplicated rather than counted per occurrence: 1,443 copies of the same
    libpff message tell you nothing 1 copy does not, and the count is tracked
    separately anyway.
    """
    # libpff's messages are long chains of internal call failures. The first
    # line names the operation that failed, which is the part worth keeping.
    summary = detail.strip().split("\n")[0][:200]
    if summary not in diagnostics and len(diagnostics) < MAX_DIAGNOSTICS:
        diagnostics.append(summary)


#: Emit a progress frame at most this often, in items.
#:
#: One frame per item would be 2,556 pipe writes for a modest mailbox and far
#: more for a real one — the reporting would cost more than the walk it
#: reports on. At this rate a bar still moves smoothly.
PROGRESS_EVERY = 25


def expand(
    path: str | os.PathLike[str],
    on_progress: Callable[[int, int | None, str], None] | None = None,
) -> dict[str, Any]:
    """List a container's members. Opens no member's content.

    `on_progress(done, total, stage)` is called as the walk proceeds. `total`
    is None while it is unknown — a PST's item count only exists after a pass
    over its folders, so that phase is genuinely indeterminate and says so.

    Returns the members AND what could not be read. The second half is not
    optional: a member list that silently omitted what the reader could not
    see would tell an investigator the mailbox held less than it does, and
    they would have no way to know. An incomplete answer is fine; an
    incomplete answer presented as complete is not.
    """
    reader = open_container(path)
    try:
        report = on_progress or (lambda done, total, stage: None)

        # A total up front where one is cheaply knowable, None where it is
        # not. Inventing a denominator would be worse than admitting there
        # isn't one: a bar that jumps to 90% and sits there is a bar nobody
        # trusts the second time.
        total = reader.estimate_total() if hasattr(reader, "estimate_total") else None
        report(0, total, "counting" if total is None else "listing")

        members = []
        for index, member in enumerate(reader.members(), start=1):
            members.append(member.as_dict())
            if index % PROGRESS_EVERY == 0:
                report(index, total, "listing")
        report(len(members), total or len(members), "listing")

        warnings = reader.warnings() if hasattr(reader, "warnings") else []
        diagnostics = getattr(reader, "diagnostics", [])
        return {
            "members": members,
            "warnings": warnings,
            "diagnostics": diagnostics,
        }
    finally:
        reader.close()


# One open reader per container, for the life of this process.
#
# The parent now holds one sidecar per container and feeds it every member, so
# this is opened once and reused rather than re-opened per member. Both halves
# of that matter, and both were measured on a real 38 MB mailbox:
#
#   * **Cost.** `read_member` used to re-open the container AND re-walk it to
#     find one entry — O(n) per member, O(n²) per container. A full walk of
#     that mailbox takes 5.4 s, and both `read-member` and `convert-member` did
#     one each: 2,619 members x 2 walks x 5.4 s is roughly EIGHT HOURS. Opening
#     once makes it one walk.
#
#   * **Locking.** Outlook holds byte-range locks on an open PST. Every re-open
#     raced them, so members failed at random and were reported as a damaged
#     mailbox. One open is one race instead of 5,238.
_OPEN_CONTAINERS: dict[str, ContainerReader] = {}


def cached_container(path: str | os.PathLike[str]) -> ContainerReader:
    """Open a container, or hand back the one already open for this process.

    Keyed by resolved path so two spellings of the same file share a reader.
    """
    key = os.path.realpath(path)
    reader = _OPEN_CONTAINERS.get(key)
    if reader is None:
        reader = open_container(path)
        # Populate whatever lookup the reader needs to resolve an entry
        # without a fresh walk. For a zip this is free — the central directory
        # is already parsed. For a PST it is the one walk this cache exists to
        # make sure happens only once.
        prepare = getattr(reader, "prepare", None)
        if prepare is not None:
            prepare()
        _OPEN_CONTAINERS[key] = reader
    return reader


def close_containers() -> None:
    """Release every open container. Called when the sidecar shuts down."""
    for reader in _OPEN_CONTAINERS.values():
        try:
            reader.close()
        except Exception:  # noqa: BLE001
            pass
    _OPEN_CONTAINERS.clear()


def read_member(path: str | os.PathLike[str], entry: str) -> tuple[str, bytes]:
    """Read one member into memory. Returns (name, bytes)."""
    reader = cached_container(path)
    name = reader.name_of(entry)
    if name is None:
        raise ContainerRefused(
            reason=f"member {entry!r} not found",
            message="That item is no longer available in this container.",
        )
    return name, reader.read(entry)


def stream_for(name: str, data: bytes) -> Any:
    """Wrap member bytes for Docling.

    The one place a DocumentStream is constructed, so the BytesIO hazard has
    exactly one site to audit. See `_STREAM_UNSAFE_SUFFIXES`.
    """
    from docling.datamodel.base_models import DocumentStream

    return DocumentStream(name=name, stream=io.BytesIO(data))
