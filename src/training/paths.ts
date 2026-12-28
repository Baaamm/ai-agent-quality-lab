/** Every file of the training pipeline. Inputs live in training/data, results in training/out. */
export const PATHS = {
  questions: "training/data/questions.json",
  cases: "data/travelbot/cases.json",
  proposals: "training/out/proposals.json",
  reviewed: "training/out/reviewed.json",
  train: "training/out/train.jsonl",
  validation: "training/out/val.jsonl",
  test: "training/out/test.jsonl",
  dataReport: "training/out/data-report.json",
  labelStudioProject: "training/out/label-studio-project.json",
  runInfo: "training/out/run.json",
  pythonPredictions: "training/out/python-predictions.json",
  evalReport: "training/out/eval-report.json",
} as const;
