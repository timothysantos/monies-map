import { canRecognizeCitibankActivityCsv } from "../lib/statement-import/citibank-activity-csv";
import { canRecognizeHsbcActivityCsv } from "../lib/statement-import/hsbc-activity-csv";
import { canRecognizeOcbcActivityCsv } from "../lib/statement-import/ocbc-activity-csv";

export function classifyImportFile({ fileName, fileType, text, activityContext }) {
  if (/\.hsbc-ocr\.tsv$/i.test(fileName) || text.startsWith("__OCR_TSV__")) {
    return "ocr-statement";
  }

  if (/\.pdf$/i.test(fileName) || fileType === "application/pdf") {
    return "pdf";
  }

  if (/\.xls$/i.test(fileName) || fileType === "application/vnd.ms-excel") {
    return "xls";
  }

  if (/\.csv$/i.test(fileName) && canRecognizeCitibankActivityCsv(text, fileName, activityContext)) {
    return "citibank-activity-csv";
  }

  // HSBC before OCBC: both banks name the export "TransactionHistory", and
  // OCBC's check trusts the name with an OCBC account selected, while HSBC's
  // always needs HSBC's three-column card rows, which OCBC files never have.
  if (/\.csv$/i.test(fileName) && canRecognizeHsbcActivityCsv(text, fileName, activityContext)) {
    return "hsbc-activity-csv";
  }

  if (/\.csv$/i.test(fileName) && canRecognizeOcbcActivityCsv(text, fileName, activityContext)) {
    return "ocbc-activity-csv";
  }

  return "unknown";
}
