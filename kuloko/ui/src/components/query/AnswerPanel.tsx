import { QueryResponse } from "@/lib/types/query";

interface AnswerPanelProps {
  result: QueryResponse | null;
  error: string | null;
  loading: boolean;
}

export function AnswerPanel({ result, error, loading }: AnswerPanelProps) {
  if (loading) {
    return (
      <div className="card">
        <h2>Answer</h2>
        <p>Running retrieval and generation...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card">
        <h2>Answer</h2>
        <p>{error}</p>
      </div>
    );
  }

  if (!result) {
    return (
      <div className="card">
        <h2>Answer</h2>
        <p>Submit a query to view an answer.</p>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Answer</h2>
      <p style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{result.answer}</p>
      <p>
        <strong>Model:</strong> {result.model}
      </p>
    </div>
  );
}
