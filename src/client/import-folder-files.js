// A whole folder of bank files (friction fix 1): a dropped folder is walked
// (DataTransferItem.webkitGetAsEntry), and "Choose a folder" hands over every
// file under it (an input with webkitdirectory, each file with its
// webkitRelativePath). Either way the files are sorted into bank files and
// the rest: anything that is not a bank file is left out and named. System
// files (".DS_Store", "._x") are not the person's files and are skipped
// without a word. The walk stops at a few levels and a few dozen files, so a
// folder dropped by mistake cannot read a whole disk.

export const FOLDER_FILE_LIMIT = 60;
export const FOLDER_DEPTH_LIMIT = 3;

// The kinds of file the import reads (the file input's accept list).
const BANK_FILE_NAME = /\.(csv|pdf|xls|tsv)$/i;
const BANK_FILE_TYPES = new Set(["text/csv", "application/pdf", "application/vnd.ms-excel", "text/tab-separated-values"]);

export function isBankFile(file) {
  return BANK_FILE_NAME.test(file?.name ?? "") || BANK_FILE_TYPES.has(file?.type ?? "");
}

function isSystemFile(name = "") {
  return name.startsWith(".") || name === "Thumbs.db" || name === "desktop.ini";
}

/**
 * Sorts picked or dropped files into bank files and the names left out.
 * @param {File[]} files
 * @param {{ folderName?: string, truncated?: boolean }} [source]
 * @returns {{ files: File[], leftOut: string[], folderName: string, truncated: boolean }}
 */
export function sortImportFiles(files, { folderName = "", truncated = false } = {}) {
  const bankFiles = [];
  const leftOut = [];
  for (const file of files) {
    if (isSystemFile(file.name)) continue;
    if (isBankFile(file)) {
      bankFiles.push(file);
    } else {
      leftOut.push(file.name);
    }
  }
  return { files: bankFiles, leftOut, folderName, truncated };
}

/**
 * The files an input with webkitdirectory gave, with the folder's name from
 * their paths ("December statements/eStatement.pdf"). Files deeper than the
 * depth limit, and past the file limit, are not read.
 * @param {File[]} files
 */
export function readPickedFolder(files) {
  const folderName = files.map((file) => String(file.webkitRelativePath ?? "").split("/")[0]).find(Boolean) ?? "";
  const shallow = files.filter((file) => String(file.webkitRelativePath ?? file.name).split("/").length - 1 <= FOLDER_DEPTH_LIMIT);
  const kept = shallow.slice(0, FOLDER_FILE_LIMIT);
  return sortImportFiles(kept, { folderName, truncated: kept.length < files.length });
}

/**
 * What a drop holds, read while the drop event is still running (the browser
 * empties `dataTransfer` once it returns): its entries, when it has a folder,
 * and its plain files. Hand the result to `readDroppedEntries`.
 * @param {DataTransfer} dataTransfer
 */
export function takeDropEntries(dataTransfer) {
  const files = Array.from(dataTransfer?.files ?? []);
  const entries = Array.from(dataTransfer?.items ?? [])
    .filter((item) => item.kind === "file" && typeof item.webkitGetAsEntry === "function")
    .map((item) => item.webkitGetAsEntry())
    .filter(Boolean);
  return { files, entries: entries.some((entry) => entry.isDirectory) ? entries : [] };
}

/**
 * The files of a drop: a folder's files, walked up to the limits, or the
 * dropped files as they were.
 * @param {{ files: File[], entries: any[] }} taken from takeDropEntries
 * @returns {Promise<{ files: File[], leftOut: string[], folderName: string, truncated: boolean }>}
 */
export async function readDroppedEntries({ files, entries }) {
  if (!entries.length) {
    return sortImportFiles(files);
  }
  const folders = entries.filter((entry) => entry.isDirectory);
  const collected = [];
  const state = { truncated: false };
  for (const entry of entries) {
    await walkEntry(entry, 0, collected, state);
  }
  return sortImportFiles(collected, {
    folderName: folders.length === 1 ? folders[0].name : "",
    truncated: state.truncated
  });
}

async function walkEntry(entry, depth, collected, state) {
  if (collected.length >= FOLDER_FILE_LIMIT) {
    state.truncated = true;
    return;
  }
  if (entry.isFile) {
    if (isSystemFile(entry.name)) return;
    collected.push(await new Promise((resolve, reject) => entry.file(resolve, reject)));
    return;
  }
  if (!entry.isDirectory) return;
  if (depth >= FOLDER_DEPTH_LIMIT) {
    state.truncated = true;
    return;
  }
  for (const child of await readAllEntries(entry.createReader())) {
    await walkEntry(child, depth + 1, collected, state);
  }
}

// readEntries answers in pages (Chromium: 100 at a time) until it answers
// an empty one. Entries come in the order the system lists them; they are
// sorted by name so a folder reads the same every time.
async function readAllEntries(reader) {
  const all = [];
  for (let page = 0; page < 20; page += 1) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    all.push(...batch);
  }
  return all.sort((left, right) => left.name.localeCompare(right.name));
}
