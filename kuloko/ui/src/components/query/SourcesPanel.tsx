import { QuerySource } from "@/lib/types/query";

interface SourcesPanelProps {
  sources?: QuerySource[];
}

export function SourcesPanel({ sources }: SourcesPanelProps) {
  return (
    <div className="card">
      <h2>Sources</h2>
      {!sources || sources.length === 0 ? (
        <p>No explicit sources returned for this answer.</p>
      ) : (
        <ul>
          {sources.map((source, index) => (
            <li key={`${source.source}-${index}`}>{source.source}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
