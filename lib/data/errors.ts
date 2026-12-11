// A pipeline change that names an entry, a stage or an owner that does not exist (a stale tab, a
// hand-made request). Both data modes throw it, and the API routes answer 404 instead of a 500.
export class PipelineRecordNotFoundError extends Error {
  constructor(readonly record: "entry" | "stage" | "owner") {
    super(`Pipeline ${record} not found`);
    this.name = "PipelineRecordNotFoundError";
  }
}
