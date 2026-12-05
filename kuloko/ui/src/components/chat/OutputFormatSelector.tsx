"use client";

import { OUTPUT_FORMAT_OPTIONS, OutputFormat } from "@/types/dashboard";

export function OutputFormatSelector({
  value,
  onChange,
  disabled
}: {
  value: OutputFormat;
  onChange: (value: OutputFormat) => void;
  disabled?: boolean;
}) {
  return (
    <label className="outputFormatSelector">
      <span className="outputFormatSelectorLabel">Output</span>
      <select
        aria-label="Output format"
        // CHT-12: the descriptions existed but were never shown.
        title={OUTPUT_FORMAT_OPTIONS.find((option) => option.value === value)?.description}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as OutputFormat)}
      >
        {OUTPUT_FORMAT_OPTIONS.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.disabled ? `${option.label} - Coming soon` : option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
