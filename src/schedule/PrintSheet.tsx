import { memo, useId, type CSSProperties } from "react";
import type { PrintMark, PrintPage } from "../lib/exports";

/** A gray from 0 (black) to 1 (white). */
function shade(gray: number) {
  const level = Math.round(gray * 255);
  return `rgb(${level} ${level} ${level})`;
}

function Mark({
  mark,
  clipId,
}: {
  mark: PrintMark;
  clipId?: string | undefined;
}) {
  if (mark.kind === "text")
    return (
      <text
        x={mark.x}
        y={mark.y}
        fontSize={mark.size}
        fill={mark.ink}
        stroke={mark.bold ? mark.ink : undefined}
        strokeWidth={mark.bold || undefined}
        clipPath={clipId ? `url(#${clipId})` : undefined}
      >
        {mark.text}
      </text>
    );
  const box = {
    x: mark.x,
    y: mark.y,
    width: mark.w,
    height: mark.h,
    rx: mark.r || undefined,
  };
  return mark.kind === "fill" ? (
    <rect {...box} fill={shade(mark.gray)} />
  ) : (
    <rect
      {...box}
      fill="none"
      stroke={shade(mark.gray)}
      strokeWidth={mark.line}
      strokeDasharray={mark.dash.length ? mark.dash.join(" ") : undefined}
    />
  );
}

/** One page, drawn from the same shapes the desktop writes into the PDF. */
export const PrintSheet = memo(function PrintSheet({
  page,
  width,
  height,
}: {
  page: PrintPage;
  width: number;
  height: number;
}) {
  const uid = useId();
  const seenClips = new Map<string, string>();
  const clips: {
    id: string;
    rect: readonly [number, number, number, number];
  }[] = [];
  const clipIds = page.marks.map((mark) => {
    if (mark.kind === "text" && mark.clip) {
      const key = mark.clip.join(",");
      let id = seenClips.get(key);
      if (!id) {
        id = `${uid}-c-${clips.length}`;
        seenClips.set(key, id);
        clips.push({ id, rect: mark.clip });
      }
      return id;
    }
    return undefined;
  });
  return (
    <figure
      className="wp-sheet"
      aria-label={page.label}
      style={
        { "--page-width": width, "--page-height": height } as CSSProperties
      }
    >
      <figcaption className="wp-sheet-caption">{page.label}</figcaption>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="document"
        aria-label={page.label}
      >
        {clips.length > 0 && (
          <defs>
            {clips.map(({ id, rect: [x, y, w, h] }) => (
              <clipPath key={id} id={id}>
                <rect x={x} y={y} width={w} height={h} />
              </clipPath>
            ))}
          </defs>
        )}
        {page.marks.map((mark, i) => (
          <Mark key={i} mark={mark} clipId={clipIds[i]} />
        ))}
      </svg>
    </figure>
  );
});
