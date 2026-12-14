"use client";

import * as React from "react";
import { Input } from "@/components/ui/Input";

/**
 * Tax percentage, 0 to 100. Keeps the typed text itself, so the starting 0 disappears on focus
 * (typing 5 shows "5", not "05") and "0.5" can still be typed.
 */
export function TaxRateInput({
  id,
  value,
  onChange,
  className,
}: {
  id: string;
  value: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  const [text, setText] = React.useState(String(value));

  // Follow changes made from outside, such as the saved rate arriving on the edit page.
  React.useEffect(() => {
    setText((current) => (Number(current) === value ? current : String(value)));
  }, [value]);

  return (
    <Input
      id={id}
      type="number"
      min={0}
      max={100}
      step="0.01"
      placeholder="0"
      className={className}
      value={text}
      onFocus={() => {
        if (text === "0") setText("");
      }}
      onBlur={() => setText(String(value))}
      onChange={(e) => {
        const typed = Number(e.target.value) || 0;
        const rate = Math.min(100, Math.max(0, typed));
        setText(rate === typed ? e.target.value : String(rate));
        onChange(rate);
      }}
    />
  );
}
