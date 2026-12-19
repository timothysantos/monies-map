import { useLayoutEffect } from "react";

/**
 * Keeps a growing text box exactly as tall as its text: after each change
 * of `value`, and again when its width changes (the amount moving under the
 * title, a turned phone, a sheet settling), since a new width wraps the
 * text onto a different number of lines, and when a web font arrives (the
 * new look's light 200 face loads the first time a sheet's name uses it,
 * and its letters are a different width). Without these, a line hides
 * above or below the box (the fit check, docs/code-spec.md).
 * @param {{ current: HTMLTextAreaElement | null }} ref
 * @param {string} value
 */
export function useFitHeight(ref, value) {
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return undefined;
    const fit = () => {
      field.style.height = "auto";
      field.style.height = `${field.scrollHeight}px`;
    };
    fit();
    const fonts = typeof document === "undefined" ? null : document.fonts;
    fonts?.addEventListener?.("loadingdone", fit);
    if (typeof ResizeObserver === "undefined") {
      return () => fonts?.removeEventListener?.("loadingdone", fit);
    }
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (field.clientWidth !== width) {
        width = field.clientWidth;
        fit();
      }
    });
    observer.observe(field);
    return () => {
      observer.disconnect();
      fonts?.removeEventListener?.("loadingdone", fit);
    };
  }, [ref, value]);
}
