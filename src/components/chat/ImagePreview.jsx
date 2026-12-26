import { useState } from "react";
import { Check, Copy, Download, FileImage, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

/** The picture itself on the clipboard. Every browser accepts PNG there, so others are redrawn as one. */
async function copyImage(url) {
  const png = (async () => {
    const blob = await (await fetch(url)).blob();
    if (blob.type === "image/png") return blob;
    const image = new Image();
    image.src = URL.createObjectURL(blob);
    try {
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
      return await new Promise((resolve, reject) => canvas.toBlob((made) => (made ? resolve(made) : reject(new Error("empty"))), "image/png"));
    } finally { URL.revokeObjectURL(image.src); }
  })();
  // Safari only allows this when the item is made during the click.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/**
 * An image someone attached (ADR-0364): the thumbnail opens it large, with
 * Copy and Download. One that didn't load says so and can be tried again.
 */
export function ImagePreview({ url, name }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState("");
  if (failed) return (
    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-label={`Try loading ${name} again`} onClick={() => { setAttempt(attempt + 1); setFailed(false); }}>
      <span className="flex size-12 shrink-0 items-center justify-center text-muted-foreground"><FileImage className="size-6" /></span>
      <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{name}</span><span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground"><RotateCcw className="size-3" />Couldn’t load. Try again</span></span>
    </button>
  );
  const source = attempt ? `${url}${url.includes("?") ? "&" : "?"}retry=${attempt}` : url;
  async function copy() {
    try { await copyImage(source); setCopied("Copied"); } catch { setCopied("Couldn’t copy"); }
    window.setTimeout(() => setCopied(""), 1500);
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-label={`Open ${name}`}>
          <img src={source} alt={name} loading="lazy" className="size-12 shrink-0 rounded object-contain" onError={() => setFailed(true)} />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{name}</span>
        </button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="sm:max-w-4xl">
        <DialogTitle className="truncate pr-8 text-sm">{name}</DialogTitle>
        <img src={source} alt={name} className="max-h-[70vh] w-full object-contain" />
        <div className="flex justify-end gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={copy}>{copied === "Copied" ? <Check /> : <Copy />}{copied || "Copy image"}</Button>
          <Button asChild variant="ghost" size="sm"><a href={url} download={name}><Download />Download</a></Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
