// Reading a PDF statement at intake, and the tags the read leaves on its
// queue item: `locked` when the file needed its password (the read
// consulted its unlocker, which pdf-unlock.js only does for a locked file)
// and `readByAi` when the optional AI fallback produced its rows. Both keep
// the file from ever looking right (import-ready-files-model.js): a locked
// file or one read by AI always waits for the person.
import { LockedStatementError, attachPdfUnlocker, detachPdfUnlocker } from "./pdf-unlock";

/**
 * @param {object} input
 * @param {object} input.file the File
 * @param {ReturnType<typeof import("./pdf-unlock").createPdfUnlocker>} input.unlocker this file's unlocker (its question goes to the dialog)
 * @param {object} input.readers
 * @param {(file: object) => Promise<string>} input.readers.extractText the PDF's text (opens a locked file through its unlocker)
 * @param {(text: string) => object} input.readers.parse the statement readers
 * @param {(text: string) => boolean} input.readers.isTextEmpty
 * @param {(file: object, onProgress: (event: unknown) => void) => Promise<string>} input.readers.extractOcrText
 * @param {(input: object) => Promise<object>} input.readers.parseImageStatement
 * @param {(text: string, error: unknown) => Promise<object>} input.readers.aiFallback refuses unless the person allowed it
 * @param {(parsed: object) => object} input.readers.finish
 * @param {(step: "extracting" | "parsing" | "ocr" | "ocrProgress", detail?: unknown) => void} input.readers.onStatus
 * @returns {Promise<{ parsed: any, sourceType: string, locked?: boolean, readByAi?: boolean, csvText?: string, fileName?: string }>}
 */
export async function readPdfStatementForIntake({ file, unlocker, readers }) {
  // A locked PDF asks for its password in the first read, before any text
  // reading, OCR or AI step; the password is forgotten when the read ends.
  let isLocked = false;
  const watched = {
    ...unlocker,
    remembered: () => {
      isLocked = true;
      return unlocker.remembered();
    }
  };
  attachPdfUnlocker(file, watched);
  try {
    const read = await readPdfStatement(file, readers);
    return isLocked ? { ...read, locked: true } : read;
  } finally {
    detachPdfUnlocker(file);
    unlocker.release();
  }
}

async function readPdfStatement(file, { extractText, parse, isTextEmpty, extractOcrText, parseImageStatement, aiFallback, finish, onStatus }) {
  onStatus("extracting");
  const text = await extractText(file);
  onStatus("parsing");
  try {
    return { parsed: finish(parse(text)), sourceType: "pdf" };
  } catch (error) {
    if (!isTextEmpty(text)) {
      return { parsed: finish(await aiFallback(text, error)), sourceType: "pdf", readByAi: true };
    }
  }
  onStatus("ocr");
  const onProgress = (event) => onStatus("ocrProgress", event);
  const ocrText = await extractOcrText(file, onProgress);
  onStatus("parsing");
  try {
    return { parsed: finish(await parseImageStatement({ file, firstPass: ocrText, parse, onProgress })), sourceType: "pdf" };
  } catch (error) {
    // A locked file is never read without its password and never goes to
    // the AI fallback.
    if (error instanceof LockedStatementError) {
      throw error;
    }
    // The optional AI fallback only ever sees the first pass's text.
    return { parsed: finish(await aiFallback(ocrText, error)), sourceType: "pdf", readByAi: true };
  }
}

/** The read's tags, onto its queue item. */
export function tagIntakeItem(item, read) {
  if (read?.locked) {
    item.locked = true;
  }
  if (read?.readByAi) {
    item.readByAi = true;
  }
  return item;
}
