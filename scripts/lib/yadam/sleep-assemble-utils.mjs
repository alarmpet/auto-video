/**
 * Sleep Classics Video Assembly Utilities.
 * Formats SRT captions and manages video rendering workflows.
 */

export function formatSrtTimestamp(ms) {
  const totalMs = Math.max(0, Math.floor(ms));
  const hrs = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;

  const hh = String(hrs).padStart(2, "0");
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  const mmm = String(millis).padStart(3, "0");

  return `${hh}:${mm}:${ss},${mmm}`;
}

export function generateSrtFromTimeline(timeline) {
  if (!Array.isArray(timeline)) return "";
  const blocks = [];

  for (let i = 0; i < timeline.length; i++) {
    const item = timeline[i];
    const index = i + 1;
    const startStr = formatSrtTimestamp(item.startMs || 0);
    const endStr = formatSrtTimestamp(item.endMs || (item.startMs + 3000));
    const text = (item.text || "").trim();

    blocks.push(`${index}\n${startStr} --> ${endStr}\n${text}`);
  }

  return blocks.join("\n\n") + "\n";
}
