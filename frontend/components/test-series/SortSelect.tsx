'use client';
// Sort control for the Test Series catalogue: a plain GET form field, submitted on change when
// JavaScript is available (the form's Apply button covers the no-JS case).
export default function SortSelect({ value, options }: { value: string; options: Array<{ value: string; label: string }> }) {
  return (
    <select
      name="sort"
      defaultValue={value}
      aria-label="Sort test series"
      onChange={(e) => e.currentTarget.form?.requestSubmit()}
      className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 focus:border-purple-600 focus:outline-none focus:ring-2 focus:ring-purple-100"
    >
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
