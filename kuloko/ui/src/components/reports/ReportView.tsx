interface ReportSection {
  title: string;
  body: string;
}

interface ReportViewProps {
  title: string;
  subtitle?: string;
  sections: ReportSection[];
}

export function ReportView({ title, subtitle, sections }: ReportViewProps) {
  return (
    <article className="card">
      <header style={{ marginBottom: 16 }}>
        <h2 style={{ marginBottom: 8 }}>{title}</h2>
        {subtitle ? <p>{subtitle}</p> : null}
      </header>
      {sections.map((section) => (
        <section key={section.title} style={{ marginBottom: 14 }}>
          <h3 style={{ marginBottom: 4 }}>{section.title}</h3>
          <p style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{section.body}</p>
        </section>
      ))}
    </article>
  );
}
