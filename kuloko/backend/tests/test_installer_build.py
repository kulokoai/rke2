"""The installer's build, read from its file name, so the desktop app can tell
its user that the appliance has a newer version (windows-client/app/src/shell/
updates.ts). No build in the name: None, and the app prompts for nothing."""

from kuloko_api.routers.installer import build_of


def test_the_build_script_name_carries_the_commit():
    # Positive control: the names build-qa-installer.ps1 writes.
    assert build_of("Kuloko QA_0.1.0_x64-setup_LAN-query.rag.local_bb213600.exe") == "b213600"
    assert build_of("Kuloko QA_0.1.0_x64-setup_b2463bed.exe") == "2463bed"
    assert build_of("Kuloko_0.1.0_x64-setup_b2463bed-dirty.exe") == "2463bed-dirty"
    assert build_of("Kuloko_0.1.0_x64_b2463bedaa.MSI") == "2463bedaa"


def test_a_name_without_a_build_has_none():
    assert build_of("Kuloko QA_0.1.0_x64-setup.exe") is None
    # The hand-named installers of 2026-11-08 ("_" + commit b213600): six
    # digits after the "b", not a build. They predate the check anyway.
    assert build_of("Kuloko QA_0.1.0_x64-setup_outside-7443_b213600.exe") is None
    assert build_of("setup_b123.exe") is None          # too short for a commit
    assert build_of("setup_bnotahex1.exe") is None
    assert build_of("setup_b2463bed.exe.txt") is None  # the build ends the name
    assert build_of("") is None
