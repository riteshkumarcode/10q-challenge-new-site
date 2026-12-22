'use client';

// ==============================================================================
// 10Q CHALLENGE — the ONE shared rich-text editor for admin long-form content (blogs, exam pages,
// mentorship programmes, course descriptions, CMS sections). Built on TipTap (ProseMirror):
//   * paragraph / H1–H4, bold, italic, underline, strike, text colour, highlight, alignment,
//     bulleted / numbered lists with indent / outdent, links, images (upload or media library, alt
//     text, caption, alignment, size, link, replace, remove), YouTube / Vimeo embeds, tables,
//     blockquotes, separators, code blocks, HTML source view, undo / redo, preview;
//   * paste cleanup: pasted HTML is reduced to the editor schema (scripts, styles, classes and
//     unknown markup never enter the document);
//   * value / onChange are HTML. The server sanitises again on save and before public rendering
//     (lib/content/security.ts) — the editor is never the security boundary.
// ==============================================================================
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle, Color } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import {
  Bold, Italic, Underline as UnderlineIcon, Strikethrough, AlignLeft, AlignCenter, AlignRight, AlignJustify,
  List, ListOrdered, IndentIncrease, IndentDecrease, Link2, Unlink, ImagePlus, Clapperboard, Table2, Quote, Minus,
  Code2, FileCode2, Undo2, Redo2, Eraser, Eye, PenLine, Highlighter, Palette, Trash2, Rows3, Columns3, ChevronDown,
} from 'lucide-react';
import { FigureImage, VideoEmbed, toEmbedUrl, type FigureImageAttrs } from './extensions';
import MediaLibraryDialog from './MediaLibraryDialog';
import '@/app/site-content.css';

export interface RichEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number;
  /** Accessible name of the editing area. */
  label?: string;
  /** Hide heavier tools (tables, video, source) for short rich fields such as FAQ answers. */
  compact?: boolean;
  className?: string;
}

const TEXT_COLORS = ['#17152b', '#21164d', '#5b3fc4', '#b42318', '#b54708', '#027a48', '#175cd3', '#667085'];
const HIGHLIGHTS = ['#fff1b8', '#d1fadf', '#d1e9ff', '#fde2e1', '#ede9fe'];

/** HTML considered empty (so a field can be validated as required). */
export function isEmptyRichText(html: string): boolean {
  return !String(html || '').replace(/<(img|iframe)\b/gi, 'x').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
}

function Btn({ onClick, active, disabled, label, children }: { onClick: () => void; active?: boolean; disabled?: boolean; label: string; children: React.ReactNode }) {
  return (
    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onClick} disabled={disabled} aria-label={label} title={label} aria-pressed={active}
      className={`inline-flex h-8 min-w-8 items-center justify-center rounded-md px-1.5 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:pointer-events-none disabled:opacity-35 ${active ? 'bg-purple-100 text-purple-800' : ''}`}>
      {children}
    </button>
  );
}
const Sep = () => <span aria-hidden className="mx-0.5 h-5 w-px bg-slate-200" />;

function Popover({ label, icon, children }: { label: string; icon: React.ReactNode; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Btn label={label} onClick={() => setOpen((o) => !o)} active={open}>{icon}<ChevronDown className="ml-0.5 h-3 w-3" /></Btn>
      {open && <div className="absolute left-0 top-9 z-30 rounded-xl border border-slate-200 bg-white p-2 shadow-xl" onMouseDown={(e) => e.preventDefault()}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

export default function RichEditor({ value, onChange, placeholder = 'Start writing…', minHeight = 260, label = 'Content', compact = false, className = '' }: RichEditorProps) {
  const [mode, setMode] = useState<'edit' | 'source' | 'preview'>('edit');
  const [source, setSource] = useState('');
  const [mediaOpen, setMediaOpen] = useState(false);
  const [mediaInitial, setMediaInitial] = useState<Partial<FigureImageAttrs> | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState({ href: '', newTab: false });
  const [videoOpen, setVideoOpen] = useState(false);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoError, setVideoError] = useState<string | null>(null);
  const lastEmitted = useRef<string>(value || '');

  const extensions = useMemo(() => [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4] },
      link: { openOnClick: false, autolink: true, protocols: ['mailto', 'tel'], HTMLAttributes: { rel: 'noopener noreferrer' }, isAllowedUri: (url: string) => /^(https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i.test(url) },
    }),
    TextStyle,
    Color,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Placeholder.configure({ placeholder }),
    Table.configure({ resizable: false }),
    TableRow, TableHeader, TableCell,
    FigureImage,
    VideoEmbed,
  ], [placeholder]);

  const editor = useEditor({
    extensions,
    content: value || '',
    immediatelyRender: false,
    editorProps: {
      attributes: { class: 'rich-prose rich-editor-area focus:outline-none', 'aria-label': label, 'aria-multiline': 'true', role: 'textbox' },
      // Paste cleanup: drop styling / scripts before the schema parses the clipboard.
      transformPastedHTML: (html) => html
        .replace(/<(script|style|meta|link|title|xml|o:p)[\s\S]*?(<\/\1>|\/>|>)/gi, '')
        .replace(/\s(class|style|id|lang|dir|data-[\w-]+)="[^"]*"/gi, ''),
    },
    onUpdate: ({ editor: ed }) => {
      const html = ed.isEmpty ? '' : ed.getHTML();
      lastEmitted.current = html;
      onChange(html);
    },
  });

  // External value changes (load, restore revision) replace the document; our own edits do not.
  useEffect(() => {
    if (!editor) return;
    if ((value || '') !== lastEmitted.current) {
      lastEmitted.current = value || '';
      editor.commands.setContent(value || '', { emitUpdate: false });
    }
  }, [value, editor]);

  const openImage = useCallback((ed: Editor | null) => {
    if (!ed) return;
    setMediaInitial(ed.isActive('figureImage') ? { ...(ed.getAttributes('figureImage') as FigureImageAttrs) } : null);
    setMediaOpen(true);
  }, []);

  if (!editor) {
    return <div className={`rounded-xl border border-slate-300 bg-white ${className}`} style={{ minHeight: minHeight + 44 }} aria-busy="true" />;
  }

  const blockValue = editor.isActive('heading', { level: 1 }) ? 'h1' : editor.isActive('heading', { level: 2 }) ? 'h2' : editor.isActive('heading', { level: 3 }) ? 'h3' : editor.isActive('heading', { level: 4 }) ? 'h4' : 'p';
  const setBlock = (v: string) => {
    const chain = editor.chain().focus();
    if (v === 'p') chain.setParagraph().run();
    else chain.setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 | 4 }).run();
  };
  const inTable = editor.isActive('table');
  const imageSelected = editor.isActive('figureImage');
  const inList = editor.isActive('bulletList') || editor.isActive('orderedList');

  const applyLink = () => {
    const href = link.href.trim();
    if (!href) editor.chain().focus().extendMarkRange('link').unsetLink().run();
    else editor.chain().focus().extendMarkRange('link').setLink({ href, target: link.newTab ? '_blank' : null } as any).run();
    setLinkOpen(false);
  };
  const applyVideo = () => {
    const src = toEmbedUrl(videoUrl);
    if (!src) { setVideoError('Paste a YouTube or Vimeo link (https://…).'); return; }
    editor.chain().focus().setVideoEmbed({ src, title: 'Video' }).run();
    setVideoOpen(false);
    setVideoUrl('');
    setVideoError(null);
  };

  const switchMode = (m: typeof mode) => {
    if (m === 'source') setSource(editor.getHTML());
    if (mode === 'source' && m !== 'source') editor.commands.setContent(source, { emitUpdate: true });
    setMode(m);
  };

  return (
    <div className={`overflow-hidden rounded-xl border border-slate-300 bg-white focus-within:border-purple-500 focus-within:ring-2 focus-within:ring-purple-100 ${className}`}>
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50/95 px-2 py-1.5 backdrop-blur" role="toolbar" aria-label={`${label} formatting`}>
        {mode === 'edit' ? (
          <>
            <select value={blockValue} onChange={(e) => setBlock(e.target.value)} aria-label="Text style" className="mr-1 h-8 rounded-md border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700">
              <option value="p">Paragraph</option><option value="h1">Heading 1</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option><option value="h4">Heading 4</option>
            </select>
            <Btn label="Bold" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}><Bold className="h-4 w-4" /></Btn>
            <Btn label="Italic" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic className="h-4 w-4" /></Btn>
            <Btn label="Underline" active={editor.isActive('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()}><UnderlineIcon className="h-4 w-4" /></Btn>
            <Btn label="Strikethrough" active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()}><Strikethrough className="h-4 w-4" /></Btn>
            <Popover label="Text colour" icon={<Palette className="h-4 w-4" />}>
              {(close) => (
                <div className="flex w-44 flex-wrap gap-1.5">
                  {TEXT_COLORS.map((c) => <button key={c} type="button" aria-label={`Colour ${c}`} className="h-7 w-7 rounded-md border border-slate-200" style={{ background: c }} onClick={() => { editor.chain().focus().setColor(c).run(); close(); }} />)}
                  <button type="button" className="mt-1 w-full rounded-md border border-slate-200 py-1 text-xs font-semibold text-slate-600" onClick={() => { editor.chain().focus().unsetColor().run(); close(); }}>Default colour</button>
                </div>
              )}
            </Popover>
            <Popover label="Highlight" icon={<Highlighter className="h-4 w-4" />}>
              {(close) => (
                <div className="flex w-44 flex-wrap gap-1.5">
                  {HIGHLIGHTS.map((c) => <button key={c} type="button" aria-label={`Highlight ${c}`} className="h-7 w-7 rounded-md border border-slate-200" style={{ background: c }} onClick={() => { editor.chain().focus().toggleHighlight({ color: c }).run(); close(); }} />)}
                  <button type="button" className="mt-1 w-full rounded-md border border-slate-200 py-1 text-xs font-semibold text-slate-600" onClick={() => { editor.chain().focus().unsetHighlight().run(); close(); }}>No highlight</button>
                </div>
              )}
            </Popover>
            <Sep />
            <Btn label="Align left" active={editor.isActive({ textAlign: 'left' })} onClick={() => editor.chain().focus().setTextAlign('left').run()}><AlignLeft className="h-4 w-4" /></Btn>
            <Btn label="Align centre" active={editor.isActive({ textAlign: 'center' })} onClick={() => editor.chain().focus().setTextAlign('center').run()}><AlignCenter className="h-4 w-4" /></Btn>
            <Btn label="Align right" active={editor.isActive({ textAlign: 'right' })} onClick={() => editor.chain().focus().setTextAlign('right').run()}><AlignRight className="h-4 w-4" /></Btn>
            <Btn label="Justify" active={editor.isActive({ textAlign: 'justify' })} onClick={() => editor.chain().focus().setTextAlign('justify').run()}><AlignJustify className="h-4 w-4" /></Btn>
            <Sep />
            <Btn label="Bulleted list" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}><List className="h-4 w-4" /></Btn>
            <Btn label="Numbered list" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered className="h-4 w-4" /></Btn>
            <Btn label="Increase indent" disabled={!inList || !editor.can().sinkListItem('listItem')} onClick={() => editor.chain().focus().sinkListItem('listItem').run()}><IndentIncrease className="h-4 w-4" /></Btn>
            <Btn label="Decrease indent" disabled={!inList || !editor.can().liftListItem('listItem')} onClick={() => editor.chain().focus().liftListItem('listItem').run()}><IndentDecrease className="h-4 w-4" /></Btn>
            <Sep />
            <Btn label="Insert link" active={editor.isActive('link')} onClick={() => { const a = editor.getAttributes('link'); setLink({ href: a.href || '', newTab: a.target === '_blank' }); setLinkOpen(true); }}><Link2 className="h-4 w-4" /></Btn>
            {editor.isActive('link') && <Btn label="Remove link" onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}><Unlink className="h-4 w-4" /></Btn>}
            <Btn label={imageSelected ? 'Edit image' : 'Insert image'} active={imageSelected} onClick={() => openImage(editor)}><ImagePlus className="h-4 w-4" /></Btn>
            {!compact && <Btn label="Embed video" onClick={() => { setVideoUrl(''); setVideoError(null); setVideoOpen(true); }}><Clapperboard className="h-4 w-4" /></Btn>}
            {!compact && <Btn label="Insert table" onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><Table2 className="h-4 w-4" /></Btn>}
            <Btn label="Quote" active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()}><Quote className="h-4 w-4" /></Btn>
            <Btn label="Separator" onClick={() => editor.chain().focus().setHorizontalRule().run()}><Minus className="h-4 w-4" /></Btn>
            {!compact && <Btn label="Code block" active={editor.isActive('codeBlock')} onClick={() => editor.chain().focus().toggleCodeBlock().run()}><Code2 className="h-4 w-4" /></Btn>}
            <Btn label="Clear formatting" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}><Eraser className="h-4 w-4" /></Btn>
            <Sep />
            <Btn label="Undo" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}><Undo2 className="h-4 w-4" /></Btn>
            <Btn label="Redo" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}><Redo2 className="h-4 w-4" /></Btn>
          </>
        ) : (
          <span className="px-2 text-xs font-bold text-slate-600">{mode === 'source' ? 'HTML source (cleaned when you switch back and again on save)' : 'Preview'}</span>
        )}
        <span className="ml-auto flex items-center gap-0.5">
          <Btn label="Edit" active={mode === 'edit'} onClick={() => switchMode('edit')}><PenLine className="h-4 w-4" /></Btn>
          {!compact && <Btn label="HTML source" active={mode === 'source'} onClick={() => switchMode('source')}><FileCode2 className="h-4 w-4" /></Btn>}
          <Btn label="Preview" active={mode === 'preview'} onClick={() => switchMode('preview')}><Eye className="h-4 w-4" /></Btn>
        </span>
      </div>

      {mode === 'edit' && (inTable || imageSelected) && (
        <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-purple-50/60 px-2 py-1 text-xs">
          {inTable && (
            <>
              <span className="mr-1 font-bold text-purple-900">Table:</span>
              <Btn label="Add row below" onClick={() => editor.chain().focus().addRowAfter().run()}><Rows3 className="h-4 w-4" /><span className="ml-1">+Row</span></Btn>
              <Btn label="Delete row" onClick={() => editor.chain().focus().deleteRow().run()}><Rows3 className="h-4 w-4" /><span className="ml-1">−Row</span></Btn>
              <Btn label="Add column right" onClick={() => editor.chain().focus().addColumnAfter().run()}><Columns3 className="h-4 w-4" /><span className="ml-1">+Col</span></Btn>
              <Btn label="Delete column" onClick={() => editor.chain().focus().deleteColumn().run()}><Columns3 className="h-4 w-4" /><span className="ml-1">−Col</span></Btn>
              <Btn label="Toggle header row" onClick={() => editor.chain().focus().toggleHeaderRow().run()}><span className="font-bold">Header</span></Btn>
              <Btn label="Delete table" onClick={() => editor.chain().focus().deleteTable().run()}><Trash2 className="h-4 w-4 text-red-600" /></Btn>
            </>
          )}
          {imageSelected && (
            <>
              <span className="mr-1 font-bold text-purple-900">Image:</span>
              <Btn label="Edit or replace image" onClick={() => openImage(editor)}><ImagePlus className="h-4 w-4" /><span className="ml-1">Edit / replace</span></Btn>
              {(['left', 'center', 'right'] as const).map((a) => (
                <Btn key={a} label={`Align image ${a}`} active={editor.getAttributes('figureImage').align === a} onClick={() => editor.chain().focus().updateFigureImage({ align: a }).run()}>
                  {a === 'left' ? <AlignLeft className="h-4 w-4" /> : a === 'center' ? <AlignCenter className="h-4 w-4" /> : <AlignRight className="h-4 w-4" />}
                </Btn>
              ))}
              {(['small', 'medium', 'large', 'full'] as const).map((z) => (
                <Btn key={z} label={`Image size ${z}`} active={editor.getAttributes('figureImage').size === z} onClick={() => editor.chain().focus().updateFigureImage({ size: z }).run()}><span className="font-semibold">{z === 'small' ? 'S' : z === 'medium' ? 'M' : z === 'large' ? 'L' : 'Full'}</span></Btn>
              ))}
              <Btn label="Remove image" onClick={() => editor.chain().focus().deleteSelection().run()}><Trash2 className="h-4 w-4 text-red-600" /></Btn>
            </>
          )}
        </div>
      )}

      {linkOpen && mode === 'edit' && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2 text-sm">
          <input autoFocus value={link.href} onChange={(e) => setLink((l) => ({ ...l, href: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } if (e.key === 'Escape') setLinkOpen(false); }}
            placeholder="https://… or /courses" aria-label="Link address" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 outline-none focus:border-purple-500" />
          <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><input type="checkbox" checked={link.newTab} onChange={(e) => setLink((l) => ({ ...l, newTab: e.target.checked }))} />Open in new tab</label>
          <button type="button" onClick={applyLink} className="rounded-lg bg-purple-800 px-3 py-1.5 text-xs font-bold text-white">Apply</button>
          <button type="button" onClick={() => setLinkOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600">Cancel</button>
        </div>
      )}
      {videoOpen && mode === 'edit' && (
        <div className="border-b border-slate-200 bg-white px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <input autoFocus value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyVideo(); } if (e.key === 'Escape') setVideoOpen(false); }}
              placeholder="YouTube or Vimeo link" aria-label="Video link" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 outline-none focus:border-purple-500" />
            <button type="button" onClick={applyVideo} className="rounded-lg bg-purple-800 px-3 py-1.5 text-xs font-bold text-white">Embed</button>
            <button type="button" onClick={() => setVideoOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-600">Cancel</button>
          </div>
          {videoError && <p role="alert" className="mt-1 text-xs font-semibold text-red-700">{videoError}</p>}
        </div>
      )}

      {mode === 'edit' && <EditorContent editor={editor} className="rich-editor px-5 py-4" style={{ minHeight }} />}
      {mode === 'source' && (
        <textarea value={source} onChange={(e) => setSource(e.target.value)} spellCheck={false} aria-label={`${label} HTML source`}
          className="block w-full resize-y bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 outline-none" style={{ minHeight }} />
      )}
      {mode === 'preview' && (
        <div className="rich-prose px-5 py-4" style={{ minHeight }} dangerouslySetInnerHTML={{ __html: editor.getHTML() }} />
      )}

      <MediaLibraryDialog
        open={mediaOpen}
        initial={mediaInitial}
        onClose={() => setMediaOpen(false)}
        onSelect={(r) => {
          if (mediaInitial?.src) editor.chain().focus().updateFigureImage(r).run();
          else editor.chain().focus().setFigureImage(r).run();
          setMediaOpen(false);
        }}
      />
    </div>
  );
}
