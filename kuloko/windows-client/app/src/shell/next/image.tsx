/**
 * Stand-in for `next/image`. Every use in the web UI is a local asset with
 * `unoptimized`, so a plain `<img>` is exactly what Next rendered.
 */

import type { ImgHTMLAttributes } from "react";

type Props = ImgHTMLAttributes<HTMLImageElement> & {
  priority?: boolean;
  unoptimized?: boolean;
  fill?: boolean;
  quality?: number;
  placeholder?: string;
};

export default function Image({ priority, unoptimized: _u, fill: _f, quality: _q, placeholder: _p, ...rest }: Props) {
  return <img decoding="async" loading={priority ? "eager" : "lazy"} {...rest} />;
}
