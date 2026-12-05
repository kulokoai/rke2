"use client";

import { Fragment, useCallback, useState } from "react";
import { EvidenceImage } from "@/components/media/EvidenceImage";
import { EvidenceLightbox, type EvidenceItem } from "@/components/media/EvidenceLightbox";
import { documentPreviewUrl } from "@/lib/api/documentsClient";
import type { AnswerImage } from "@/lib/types/query";
import { segmentMessage, type MessageSegment } from "@/lib/chat/imageTokens";
import { renderLightMarkdown } from "@/lib/chat/lightMarkdown";

interface MessageContentProps {
  text: string;
  images?: AnswerImage[];
}

// Renders a model answer, splitting on [IMG-n] / [IMG-1,2,3] tokens into a
// mix of text paragraphs, inline images, and image carousels. Unknown or
// malformed tokens fall through as literal text so the user can still see
// what the model attempted to cite.
export function MessageContent({ text, images }: MessageContentProps) {
  const [lightbox, setLightbox] = useState<{ items: AnswerImage[]; index: number } | null>(null);

  const openLightbox = useCallback((items: AnswerImage[], index: number) => {
    setLightbox({ items, index });
  }, []);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  const stepLightbox = useCallback((delta: number) => {
    setLightbox((prev) => {
      if (!prev) return prev;
      const len = prev.items.length;
      if (len === 0) return prev;
      const nextIndex = (prev.index + delta + len) % len;
      return { items: prev.items, index: nextIndex };
    });
  }, []);

  const segments = segmentMessage(text, images);

  if (segments.length === 0) {
    return <p>{text}</p>;
  }

  return (
    <Fragment>
      {segments.map((segment, idx) => (
        <SegmentNode key={idx} segment={segment} onOpenLightbox={openLightbox} />
      ))}
      {lightbox ? (
        <EvidenceLightbox
          items={lightbox.items.map(toEvidenceItem)}
          index={lightbox.index}
          onClose={closeLightbox}
          onStep={stepLightbox}
        />
      ) : null}
    </Fragment>
  );
}

function SegmentNode({
  segment,
  onOpenLightbox
}: {
  segment: MessageSegment;
  onOpenLightbox: (items: AnswerImage[], index: number) => void;
}) {
  if (segment.kind === "text") {
    return <TextSegment text={segment.text} />;
  }
  if (segment.kind === "image") {
    return (
      <ImageBlock
        image={segment.image}
        onOpen={() => onOpenLightbox([segment.image], 0)}
      />
    );
  }
  return (
    <ImageCarousel
      images={segment.images}
      onOpen={(idx) => onOpenLightbox(segment.images, idx)}
    />
  );
}

// Split a text segment on blank lines into paragraphs so model answers that
// already contain Markdown-style line breaks render the way the user wrote
// them, without pulling in a full Markdown renderer.
function TextSegment({ text }: { text: string }) {
  // Paragraphs, plus the small Markdown subset answers use (bold, lists…),
  // as React elements — never HTML. See lib/chat/lightMarkdown.tsx.
  return <Fragment>{renderLightMarkdown(text)}</Fragment>;
}

function ImageBlock({ image, onOpen }: { image: AnswerImage; onOpen: () => void }) {
  return (
    <figure className="messageImage">
      <button
        type="button"
        className="messageImageButton"
        onClick={onOpen}
        title={image.caption ?? image.source}
      >
        <EvidenceImage
          src={documentPreviewUrl(image.assetId)}
          alt={image.caption ?? image.source}
          width={image.width ?? undefined}
          height={image.height ?? undefined}
        />
      </button>
      {image.caption ? (
        <figcaption className="messageImageCaption">
          <span className="messageImageCaptionText">{image.caption}</span>
          <ImageMeta image={image} />
        </figcaption>
      ) : (
        <figcaption className="messageImageCaption">
          <ImageMeta image={image} />
        </figcaption>
      )}
    </figure>
  );
}

function ImageMeta({ image }: { image: AnswerImage }) {
  const parts: string[] = [];
  parts.push(image.source);
  if (typeof image.pageNumber === "number") parts.push(`page ${image.pageNumber}`);
  return <span className="messageImageMeta">{parts.join(" • ")}</span>;
}

function ImageCarousel({
  images,
  onOpen
}: {
  images: AnswerImage[];
  onOpen: (index: number) => void;
}) {
  const [index, setIndex] = useState(0);
  const safeIndex = Math.min(Math.max(0, index), images.length - 1);
  const current = images[safeIndex];
  if (!current) return null;
  const goPrev = () => setIndex((safeIndex - 1 + images.length) % images.length);
  const goNext = () => setIndex((safeIndex + 1) % images.length);

  return (
    <div className="messageImageCarousel" role="region" aria-label="Image carousel">
      <div className="carouselStage">
        <button
          type="button"
          className="carouselNav carouselPrev"
          onClick={goPrev}
          aria-label="Previous image"
        >
          ‹
        </button>
        <button
          type="button"
          className="carouselSlide"
          onClick={() => onOpen(safeIndex)}
          title={current.caption ?? current.source}
        >
          <EvidenceImage
            src={documentPreviewUrl(current.assetId)}
            alt={current.caption ?? current.source}
            width={current.width ?? undefined}
            height={current.height ?? undefined}
          />
        </button>
        <button
          type="button"
          className="carouselNav carouselNext"
          onClick={goNext}
          aria-label="Next image"
        >
          ›
        </button>
      </div>
      <div className="carouselCaption">
        {current.caption ? (
          <span className="messageImageCaptionText">{current.caption}</span>
        ) : null}
        <span className="messageImageMeta">
          {current.source}
          {typeof current.pageNumber === "number" ? ` • page ${current.pageNumber}` : ""}
          {` • ${safeIndex + 1} of ${images.length}`}
        </span>
      </div>
      <div className="carouselDots" role="tablist">
        {images.map((_, i) => (
          <button
            key={i}
            type="button"
            className={`carouselDot${i === safeIndex ? " active" : ""}`}
            onClick={() => setIndex(i)}
            aria-label={`Go to image ${i + 1}`}
            aria-selected={i === safeIndex}
            role="tab"
          />
        ))}
      </div>
    </div>
  );
}

// WP-F0D: answer images open in the shared viewer (components/media). No
// Download action here: the source drawer offers the document itself.
function toEvidenceItem(image: AnswerImage): EvidenceItem {
  return {
    src: documentPreviewUrl(image.assetId),
    alt: image.caption ?? image.source,
    caption: image.caption,
    meta:
      image.source +
      (typeof image.pageNumber === "number" ? ` • page ${image.pageNumber}` : "")
  };
}

export default MessageContent;
