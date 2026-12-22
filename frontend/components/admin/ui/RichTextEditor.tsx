'use client';

// Compatibility wrapper: admin forms that used the old execCommand editor now get the shared
// rich-text editor (components/editor/RichEditor), so every admin text area has the same toolbar,
// media library, source view and paste cleanup. Stored HTML is still sanitised server-side.
import React from 'react';
import RichEditor from '@/components/editor/RichEditor';

export interface RichTextEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** CSS length, e.g. "240px" (kept for existing callers). */
  minHeight?: string;
  className?: string;
}

export const RichTextEditor: React.FC<RichTextEditorProps> = ({
  value,
  onChange,
  placeholder = 'Enter detailed course description, curriculum breakdown, and learning objectives...',
  minHeight = '240px',
  className = '',
}) => {
  const px = Number.parseInt(String(minHeight), 10);
  return <RichEditor value={value} onChange={onChange} placeholder={placeholder} minHeight={Number.isFinite(px) && px > 0 ? px : 240} className={className} compact={Number.isFinite(px) && px < 160} />;
};

export default RichTextEditor;
