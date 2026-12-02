/** Saving to the phone: download (Files app on iOS, Downloads on Android) or the native share sheet. */
export class FileIO {
  static save(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = name; a.rel = "noopener"; a.style.display = "none";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  /** True where the native share sheet accepts files (iOS Safari, Android Chrome). */
  static supportsFileShare(): boolean {
    try { return typeof navigator.share === "function" && !!navigator.canShare && navigator.canShare({ files: [new File([""], "a.zip", { type: "application/zip" })] }); } catch { return false; }
  }

  /** Returns false if the user dismissed the sheet. */
  static async share(blob: Blob, name: string): Promise<boolean> {
    try { await navigator.share({ files: [new File([blob], name, { type: blob.type || "application/octet-stream" })], title: name }); return true; }
    catch (e) { if ((e as DOMException).name === "AbortError") return false; throw e; }
  }
}

export const fmt = {
  bytes(n: number): string {
    if (n < 1024) return `${n} B`;
    const u = ["KB", "MB", "GB"]; let i = -1, v = n;
    do { v /= 1024; i++; } while (v >= 1024 && i < 2);
    return `${v.toFixed(v >= 100 ? 0 : 1)} ${u[i]}`;
  },
  time(sec: number): string {
    const s = Math.max(0, sec), m = Math.floor(s / 60);
    return `${String(m).padStart(2, "0")}:${(s - m * 60).toFixed(3).padStart(6, "0")}`;
  },
  db(v: number | null | undefined, digits = 1): string { return v === null || v === undefined || v <= -199 ? "−∞" : `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(digits)}`; },
  hz(f: number): string { return f >= 1000 ? `${(f / 1000).toFixed(2)} kHz` : `${f.toFixed(1)} Hz`; },
};
