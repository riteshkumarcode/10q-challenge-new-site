'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  FileText,
  Plus,
  Search,
  Edit2,
  Trash2,
  CheckCircle2,
  XCircle,
  AlertCircle,
  RefreshCw,
  ExternalLink,
  BookOpen,
  Tag,
  Clock,
  User,
  Eye,
  X,
  Copy,
  Calendar,
  Layers,
  Sparkles,
  Globe,
  Share2,
  Image as ImageIcon,
  Check,
  ChevronRight,
  TrendingUp,
  AlertTriangle,
  History,
  ArrowRight,
  Maximize2,
  Code,
  List,
  Type,
  Video,
  HelpCircle,
  MessageSquare,
} from 'lucide-react';
import { LoadingSpinner } from '@/components/admin/ui/LoadingSpinner';
import { apiClient } from '@/lib/apiClient';
import { useAdminDraft } from '@/components/admin/drafts/useAdminDraft';
import { DraftStatusBar } from '@/components/admin/drafts/DraftStatusBar';
import BlogEditorialPanel, { emptyEditorial, editorialFromRecord, editorialToPayload, type EditorialForm } from '@/components/admin/blogs/BlogEditorialPanel';
import BlogLivePreview from '@/components/admin/blogs/BlogLivePreview';
import RichEditor from '@/components/editor/RichEditor';
import MediaLibraryDialog from '@/components/editor/MediaLibraryDialog';
import {
  BlogRecord,
  BlogStatus,
  BlogCategory,
  BlogAuthor,
  BlogMediaItem,
  BlogDashboardMetrics,
  BlogRevision,
} from '@/lib/content/types';

/** ISO timestamp -> value for a datetime-local input (local time). */
function toLocalInput(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function AdminBlogsPage() {
  const [blogs, setBlogs] = useState<BlogRecord[]>([]);
  const [metrics, setMetrics] = useState<BlogDashboardMetrics | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState<'date' | 'views' | 'title'>('date');

  // Categories & Authors & Media
  const [categories, setCategories] = useState<BlogCategory[]>([]);
  const [authors, setAuthors] = useState<BlogAuthor[]>([]);
  const [mediaItems, setMediaItems] = useState<BlogMediaItem[]>([]);
  const [isMediaModalOpen, setIsMediaModalOpen] = useState(false);
  const [mediaSearch, setMediaSearch] = useState('');

  // Editor Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'content' | 'editorial' | 'seo' | 'revisions'>('content');
  const [editorialForm, setEditorialForm] = useState<EditorialForm>(emptyEditorial());
  const [contentSections, setContentSections] = useState<Array<{ id: string; text: string }> | null>(null);
  const [editingBlog, setEditingBlog] = useState<BlogRecord | null>(null);
  const [isManualSlug, setIsManualSlug] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [blogImageFor, setBlogImageFor] = useState<'cover' | 'og' | null>(null);
  const [formData, setFormData] = useState({
    title: '',
    slug: '',
    excerpt: '',
    content: '',
    author: '',
    authorId: '',
    category: 'BITSAT',
    readTime: '5 min read',
    coverImage: '/site/assets/img/blog/blog-1.jpg',
    coverImageAlt: '',
    coverImageCaption: '',
    tags: '',
    status: 'Draft' as BlogStatus,
    scheduledPublishAt: '',
    seoTitle: '',
    metaDescription: '',
    focusKeyword: '',
    canonicalUrl: '',
    robotsIndex: true,
    robotsFollow: true,
    ogTitle: '',
    ogDescription: '',
    ogImage: '',
    twitterCard: 'summary_large_image' as 'summary' | 'summary_large_image',
  });

  // Server-side drafts + unsaved-changes protection. A server draft never changes the article's
  // own status; only "Save Changes" / "Save Article" writes the article.
  const draft = useAdminDraft({
    entityType: 'blog',
    entityKey: editingBlog ? String(editingBlog.id) : 'new',
    enabled: isModalOpen,
    value: { formData, editorialForm },
    baseVersion: (editingBlog as { updatedAt?: string } | null)?.updatedAt ?? null,
    onRestore: (d) => { setFormData(d.formData); setEditorialForm(d.editorialForm); },
    label: 'Blog article',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  // Quick Action States
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [scheduleModalBlog, setScheduleModalBlog] = useState<BlogRecord | null>(null);
  const [scheduleDateTime, setScheduleDateTime] = useState('');
  const [previewTokenUrl, setPreviewTokenUrl] = useState<string | null>(null);

  const fetchBlogs = async () => {
    setIsLoading(true);
    try {
      const q = new URLSearchParams();
      if (searchTerm) q.set('search', searchTerm);
      if (categoryFilter !== 'ALL') q.set('category', categoryFilter);
      if (statusFilter !== 'ALL') q.set('status', statusFilter);
      q.set('sortBy', sortBy);

      const res = await apiClient(`/api/admin/blogs?${q.toString()}`);
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          setBlogs(json.data);
          if (json.metrics) setMetrics(json.metrics);
        }
      }
    } catch (err) {
      console.error('[AdminBlogs] Error fetching blogs:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchTaxonomyAndMedia = async () => {
    try {
      const [catsRes, authsRes, mediaRes] = await Promise.all([
        apiClient('/api/admin/blogs/categories'),
        apiClient('/api/admin/blogs/authors'),
        apiClient('/api/admin/blogs/media'),
      ]);
      if (catsRes.ok) {
        const data = await catsRes.json();
        if (data.success) setCategories(data.data);
      }
      if (authsRes.ok) {
        const data = await authsRes.json();
        if (data.success) setAuthors(data.data);
      }
      if (mediaRes.ok) {
        const data = await mediaRes.json();
        if (data.success) setMediaItems(data.data);
      }
    } catch (err) {
      console.error('[AdminBlogs] Taxonomy fetch error:', err);
    }
  };

  useEffect(() => {
    fetchBlogs();
  }, [categoryFilter, statusFilter, sortBy]);

  useEffect(() => {
    fetchTaxonomyAndMedia();
  }, []);

  // Title -> Slug auto derive
  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const title = e.target.value;
    setFormData((prev) => {
      const updated = { ...prev, title };
      if (!isManualSlug) {
        updated.slug = title
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '');
      }
      if (!prev.seoTitle || prev.seoTitle === prev.title) {
        updated.seoTitle = title;
      }
      if (!prev.ogTitle || prev.ogTitle === prev.title) {
        updated.ogTitle = title;
      }
      return updated;
    });
  };

  // Content word count & read-time auto calculation
  const handleContentChange = (content: string) => {
    const wordCount = content.replace(/<[^>]*>/g, '').split(/\s+/).filter(Boolean).length;
    const calcReadTime = `${Math.max(2, Math.ceil(wordCount / 200))} min read`;
    setFormData((prev) => ({
      ...prev,
      content,
      readTime: calcReadTime,
    }));
  };

  // Open Create Modal
  const handleOpenCreate = () => {
    setEditingBlog(null);
    setIsManualSlug(false);
    setPreviewMode(false);
    setActiveTab('content');
    setFormError(null);
    setFormSuccess(null);
    setFormData({
      title: '',
      slug: '',
      excerpt: '',
      content: '',
      author: '',
      authorId: '',
      category: categories[0]?.name || 'BITSAT',
      readTime: '5 min read',
      coverImage: mediaItems[0]?.url || '/site/assets/img/blog/blog-1.jpg',
      coverImageAlt: '',
      coverImageCaption: '',
      tags: 'BITSAT, Exam Strategy',
      status: 'Draft',
      scheduledPublishAt: '',
      seoTitle: '',
      metaDescription: '',
      focusKeyword: '',
      canonicalUrl: '',
      robotsIndex: true,
      robotsFollow: true,
      ogTitle: '',
      ogDescription: '',
      ogImage: mediaItems[0]?.url || '/site/assets/img/blog/blog-1.jpg',
      twitterCard: 'summary_large_image',
    });
    setEditorialForm(emptyEditorial());
    setContentSections(null);
    setIsModalOpen(true);
  };

  // Open Edit Modal
  const handleOpenEdit = (blog: BlogRecord) => {
    setEditingBlog(blog);
    setIsManualSlug(true);
    setPreviewMode(false);
    setActiveTab('content');
    setFormError(null);
    setFormSuccess(null);
    setFormData({
      title: blog.title,
      slug: blog.slug,
      excerpt: blog.excerpt,
      content: blog.content,
      author: blog.author,
      authorId: blog.authorId || '',
      category: blog.category,
      readTime: blog.readTime,
      // Never substitute a placeholder: saving must not give an article a cover it did not have.
      coverImage: blog.coverImage || '',
      coverImageAlt: blog.coverImageAlt || '',
      coverImageCaption: blog.coverImageCaption || '',
      tags: blog.tags.join(', '),
      status: blog.status,
      scheduledPublishAt: blog.scheduledPublishAt || '',
      seoTitle: blog.seo?.seoTitle || blog.title,
      metaDescription: blog.seo?.metaDescription || blog.excerpt,
      focusKeyword: blog.seo?.focusKeyword || '',
      canonicalUrl: blog.seo?.canonicalUrl || `https://10qchallenge.tech/blog-detail/${blog.slug}`,
      robotsIndex: blog.seo?.robotsIndex !== false,
      robotsFollow: blog.seo?.robotsFollow !== false,
      ogTitle: blog.seo?.ogTitle || blog.title,
      ogDescription: blog.seo?.ogDescription || blog.excerpt,
      ogImage: blog.seo?.ogImage || blog.coverImage || '',
      twitterCard: blog.seo?.twitterCard || 'summary_large_image',
    });
    setEditorialForm(editorialFromRecord(blog.editorial));
    setContentSections(null);
    setIsModalOpen(true);
  };

  // Submit Save or Update
  const handleSubmit = async (overrideStatus?: BlogStatus) => {
    setFormError(null);
    setFormSuccess(null);

    if (!formData.title.trim()) {
      setFormError('Article title is required.');
      return;
    }
    if (!formData.content.trim()) {
      setFormError('Article content is required.');
      return;
    }

    setIsSubmitting(true);
    try {
      const finalStatus = overrideStatus || formData.status;
      const tagsArray = formData.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const payload = {
        title: formData.title.trim(),
        slug: formData.slug.trim(),
        excerpt: formData.excerpt.trim() || formData.title.trim(),
        // Unchanged content is sent byte-for-byte (no whitespace normalisation of stored articles).
        content: editingBlog && formData.content === editingBlog.content ? editingBlog.content : formData.content.trim(),
        author: formData.author.trim(),
        authorId: formData.authorId || undefined,
        category: formData.category.trim(),
        readTime: formData.readTime,
        coverImage: formData.coverImage,
        coverImageAlt: formData.coverImageAlt.trim(),
        coverImageCaption: formData.coverImageCaption.trim() || undefined,
        tags: tagsArray,
        status: finalStatus,
        scheduledPublishAt: formData.scheduledPublishAt || undefined,
        seo: {
          seoTitle: formData.seoTitle.trim() || formData.title.trim(),
          metaDescription: formData.metaDescription.trim() || formData.excerpt.trim(),
          focusKeyword: formData.focusKeyword.trim() || undefined,
          canonicalUrl: formData.canonicalUrl.trim() || `https://10qchallenge.tech/blog-detail/${formData.slug}`,
          robotsIndex: formData.robotsIndex,
          robotsFollow: formData.robotsFollow,
          ogTitle: formData.ogTitle.trim() || formData.title.trim(),
          ogDescription: formData.ogDescription.trim() || formData.excerpt.trim(),
          ogImage: formData.ogImage || formData.coverImage,
          twitterCard: formData.twitterCard,
        },
        // Editorial fields (validated server-side). Omitted for a new article with nothing entered;
        // null on update clears them (a record that had none stays unchanged).
        ...(editingBlog || editorialToPayload(editorialForm) ? { editorial: editorialToPayload(editorialForm) } : {}),
      };

      let res: Response;
      if (editingBlog) {
        res = await apiClient(`/api/admin/blogs/${editingBlog.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            revisionSummary: `Updated via CMS (${finalStatus})`,
          }),
        });
      } else {
        res = await apiClient('/api/admin/blogs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to save article.');
      }

      await draft.clearAfterSave(json?.data?.id != null ? String(json.data.id) : undefined);
      setFormSuccess(
        editingBlog ? `Article updated successfully (${finalStatus})!` : `Article created successfully (${finalStatus})!`
      );
      fetchBlogs();
      setTimeout(() => {
        setIsModalOpen(false);
      }, 900);
    } catch (err: any) {
      setFormError(err.message || 'Error saving article.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Quick Action Handlers
  const handleQuickAction = async (id: number, action: 'publish' | 'archive' | 'restore' | 'duplicate') => {
    try {
      const res = await apiClient(`/api/admin/blogs/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (data.success) {
        fetchBlogs();
      } else {
        alert(data.error || 'Action failed.');
      }
    } catch (err: any) {
      alert(err.message || 'Action failed.');
    }
  };

  const handleScheduleSubmit = async () => {
    if (!scheduleModalBlog || !scheduleDateTime) return;
    try {
      const res = await apiClient(`/api/admin/blogs/${scheduleModalBlog.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'schedule',
          scheduledPublishAt: new Date(scheduleDateTime).toISOString(),
        }),
      });
      const data = await res.json();
      if (data.success) {
        setScheduleModalBlog(null);
        setScheduleDateTime('');
        fetchBlogs();
      } else {
        alert(data.error || 'Scheduling failed.');
      }
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirmId) return;
    setIsDeleting(true);
    try {
      const res = await apiClient(`/api/admin/blogs/${deleteConfirmId}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        setDeleteConfirmId(null);
        fetchBlogs();
      } else {
        alert(data.error || 'Deletion failed.');
      }
    } catch (err: any) {
      alert(err.message);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleGeneratePreviewLink = async (blogId: number) => {
    try {
      const res = await apiClient('/api/admin/blogs/preview-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blogId }),
      });
      const data = await res.json();
      if (data.success && data.previewUrl) {
        setPreviewTokenUrl(window.location.origin + data.previewUrl);
      }
    } catch (err) {
      alert('Failed to generate preview token.');
    }
  };

  // Restore Revision Handler
  const handleRestoreRevision = async (revisionId: string) => {
    if (!editingBlog) return;
    if (!confirm('Are you sure you want to restore this revision? It will overwrite current form fields.')) return;

    try {
      const res = await apiClient(`/api/admin/blogs/${editingBlog.id}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revisionId }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        handleOpenEdit(data.data);
        alert('Revision successfully restored!');
      } else {
        alert(data.error || 'Restore failed.');
      }
    } catch (err: any) {
      alert(err.message);
    }
  };

  // Toolbar Insert Helpers
  const insertContentSnippet = (snippet: string) => {
    setFormData((prev) => ({
      ...prev,
      content: prev.content ? `${prev.content}\n\n${snippet}` : snippet,
    }));
  };

  // Filtered media in modal
  const filteredMedia = useMemo(() => {
    if (!mediaSearch) return mediaItems;
    return mediaItems.filter((m) => m.filename.toLowerCase().includes(mediaSearch.toLowerCase()));
  }, [mediaItems, mediaSearch]);

  // SEO Score Calculator for current form
  // Unsaved editor fields for the live preview (rendered by the public article pipeline).
  const previewFields = useMemo(
    () => ({
      id: editingBlog?.id,
      title: formData.title,
      slug: formData.slug,
      excerpt: formData.excerpt,
      content: formData.content,
      author: formData.author,
      category: formData.category,
      tags: formData.tags.split(',').map((t) => t.trim()).filter(Boolean),
      coverImage: formData.coverImage,
      coverImageAlt: formData.coverImageAlt,
      coverImageCaption: formData.coverImageCaption,
      editorial: editorialToPayload(editorialForm),
    }),
    [editingBlog, formData, editorialForm]
  );

  // H2 sections of the current content (with the public heading ids) for callout placement.
  useEffect(() => {
    if (!isModalOpen || activeTab !== 'editorial') return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await apiClient('/api/admin/blogs/render-preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: formData.content, title: formData.title }),
        });
        const json = await res.json();
        if (!cancelled && json.success) setContentSections(json.sections || []);
      } catch {
        if (!cancelled) setContentSections([]);
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(t); };
  }, [isModalOpen, activeTab, formData.content, formData.title]);

  const currentSeoScore = useMemo(() => {
    let score = 0;
    if (formData.title.length >= 20 && formData.title.length <= 70) score += 20;
    if (formData.metaDescription.length >= 60 && formData.metaDescription.length <= 160) score += 20;
    if (formData.focusKeyword && formData.content.toLowerCase().includes(formData.focusKeyword.toLowerCase())) score += 20;
    if (formData.coverImage && formData.coverImageAlt) score += 20;
    if (formData.content.length > 300) score += 20;
    return score;
  }, [formData]);

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-xl">
        <div>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-400/10 border border-amber-400/20 flex items-center justify-center text-amber-400">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-2xl font-black text-slate-100">Blog CMS & Editorial Studio</h1>
              <p className="text-xs text-slate-400">Author, schedule, review and optimize educational articles with full SEO control</p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Link
            href="/blog"
            target="_blank"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-800 text-slate-300 font-bold text-xs transition-all"
          >
            <Globe className="w-4 h-4 text-slate-400" />
            <span>Public Blog</span>
            <ExternalLink className="w-3.5 h-3.5 text-slate-500" />
          </Link>
          <button
            onClick={fetchBlogs}
            className="p-2.5 rounded-xl border border-slate-700 bg-slate-800/80 hover:bg-slate-800 text-slate-300 transition-all"
            title="Refresh articles"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-amber-400' : ''}`} />
          </button>
          <button
            onClick={handleOpenCreate}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-xs shadow-lg shadow-amber-400/20 transition-all"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            <span>Create Article</span>
          </button>
        </div>
      </div>

      {/* Metrics Row */}
      {metrics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
          <div className="bg-slate-900/90 border border-slate-800 p-4 rounded-2xl flex flex-col justify-between">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">Total</span>
            <span className="text-2xl font-black text-slate-100 mt-1">{metrics.totalArticles}</span>
            <span className="text-[10px] text-slate-500 mt-1">All database items</span>
          </div>
          <div className="bg-slate-900/90 border border-emerald-500/20 p-4 rounded-2xl flex flex-col justify-between">
            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400">Published</span>
            <span className="text-2xl font-black text-emerald-400 mt-1">{metrics.publishedArticles}</span>
            <span className="text-[10px] text-emerald-500/70 mt-1">Live to students</span>
          </div>
          <div className="bg-slate-900/90 border border-amber-500/20 p-4 rounded-2xl flex flex-col justify-between">
            <span className="text-[10px] font-black uppercase tracking-wider text-amber-400">Drafts</span>
            <span className="text-2xl font-black text-amber-400 mt-1">{metrics.draftArticles}</span>
            <span className="text-[10px] text-amber-500/70 mt-1">Private WIP</span>
          </div>
          <div className="bg-slate-900/90 border border-blue-500/20 p-4 rounded-2xl flex flex-col justify-between">
            <span className="text-[10px] font-black uppercase tracking-wider text-blue-400">In Review</span>
            <span className="text-2xl font-black text-blue-400 mt-1">{metrics.inReviewArticles}</span>
            <span className="text-[10px] text-blue-500/70 mt-1">Editorial check</span>
          </div>
          <div className="bg-slate-900/90 border border-purple-500/20 p-4 rounded-2xl flex flex-col justify-between">
            <span className="text-[10px] font-black uppercase tracking-wider text-purple-400">Scheduled</span>
            <span className="text-2xl font-black text-purple-400 mt-1">{metrics.scheduledArticles}</span>
            <span className="text-[10px] text-purple-500/70 mt-1">Timed releases</span>
          </div>
          <div className="bg-slate-900/90 border border-slate-800 p-4 rounded-2xl flex flex-col justify-between">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Archived</span>
            <span className="text-2xl font-black text-slate-300 mt-1">{metrics.archivedArticles}</span>
            <span className="text-[10px] text-slate-500 mt-1">Hidden history</span>
          </div>
          <div className="bg-slate-900/90 border border-cyan-500/20 p-4 rounded-2xl flex flex-col justify-between">
            <span className="text-[10px] font-black uppercase tracking-wider text-cyan-400">Total Views</span>
            <span className="text-2xl font-black text-cyan-400 mt-1">{metrics.totalViews.toLocaleString()}</span>
            <span className="text-[10px] text-cyan-500/70 mt-1">Real page hits</span>
          </div>
          <div className="bg-slate-900/90 border border-rose-500/20 p-4 rounded-2xl flex flex-col justify-between">
            <span className="text-[10px] font-black uppercase tracking-wider text-rose-400">SEO Alerts</span>
            <span className="text-2xl font-black text-rose-400 mt-1">{metrics.seoAttentionNeeded}</span>
            <span className="text-[10px] text-rose-500/70 mt-1">Needs metadata</span>
          </div>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-5 space-y-4 shadow-lg">
        <div className="flex flex-col lg:flex-row items-center gap-4">
          <div className="relative flex-1 w-full">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && fetchBlogs()}
              placeholder="Search by title, slug, tag, or author..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-amber-400 transition-colors"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
            {/* Category Select */}
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-300 focus:outline-none focus:border-amber-400"
            >
              <option value="ALL">All Categories</option>
              {categories.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>

            {/* Sort Select */}
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-300 focus:outline-none focus:border-amber-400"
            >
              <option value="date">Sort by Date</option>
              <option value="views">Sort by Views</option>
              <option value="title">Sort by Title</option>
            </select>
          </div>
        </div>

        {/* Status Pills */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-800/80 pt-3">
          {(['ALL', 'Published', 'Draft', 'In Review', 'Scheduled', 'Archived'] as const).map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                statusFilter === st
                  ? 'bg-amber-400 text-slate-950 shadow-md'
                  : 'bg-slate-800/60 hover:bg-slate-800 text-slate-400'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Articles Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
        {isLoading ? (
          <div className="py-20 flex flex-col items-center justify-center space-y-3">
            <LoadingSpinner size="lg" />
            <p className="text-xs text-slate-500">Loading editorial database...</p>
          </div>
        ) : blogs.length === 0 ? (
          <div className="py-20 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-slate-800 text-slate-500 flex items-center justify-center mx-auto">
              <BookOpen className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-200">No articles found</h3>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              No educational articles match your search or filter criteria. Try resetting filters or create a new article.
            </p>
            <button
              onClick={handleOpenCreate}
              className="inline-flex items-center gap-2 px-4 py-2 bg-amber-400 text-slate-950 font-bold text-xs rounded-xl hover:bg-amber-500 transition-all"
            >
              <Plus className="w-4 h-4 stroke-[3]" />
              <span>Create First Article</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-[10px] font-black uppercase tracking-wider text-slate-400">
                  <th className="py-3.5 px-4">Article</th>
                  <th className="py-3.5 px-3">Category</th>
                  <th className="py-3.5 px-3">Author</th>
                  <th className="py-3.5 px-3">Status</th>
                  <th className="py-3.5 px-3 text-center">Views</th>
                  <th className="py-3.5 px-3">SEO Health</th>
                  <th className="py-3.5 px-3">Last Modified</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs">
                {blogs.map((b) => {
                  const seoAlert = !b.seo?.seoTitle || !b.seo?.metaDescription || !b.coverImage;
                  return (
                    <tr key={b.id} className="hover:bg-slate-800/30 transition-colors group">
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3">
                          <img
                            src={b.coverImage || '/site/assets/img/blog/blog-1.jpg'}
                            alt={b.coverImageAlt || b.title}
                            className="w-12 h-12 rounded-xl object-cover bg-slate-800 border border-slate-700/60 shrink-0"
                            onError={(e: any) => {
                              e.currentTarget.src = '/site/assets/img/blog/blog-1.jpg';
                            }}
                          />
                          <div className="min-w-0 max-w-sm">
                            <h4 className="font-bold text-slate-200 truncate group-hover:text-amber-400 transition-colors">
                              {b.title}
                            </h4>
                            <p className="text-[11px] text-slate-500 font-mono truncate">/{b.slug}</p>
                            <div className="flex items-center gap-2 mt-1">
                              <span className="text-[10px] text-slate-400 flex items-center gap-1">
                                <Clock className="w-3 h-3" /> {b.readTime}
                              </span>
                              {b.revisions && b.revisions.length > 1 && (
                                <span className="text-[10px] text-slate-400 flex items-center gap-0.5 bg-slate-800 px-1.5 py-0.5 rounded">
                                  <History className="w-2.5 h-2.5" /> v{b.revisions.length}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-3">
                        <span className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-800 text-slate-300 border border-slate-700/60">
                          {b.category}
                        </span>
                      </td>

                      <td className="py-3.5 px-3 text-slate-300">
                        <div className="flex items-center gap-1.5">
                          <User className="w-3.5 h-3.5 text-slate-500" />
                          <span className="truncate max-w-[120px]">{b.author}</span>
                        </div>
                      </td>

                      <td className="py-3.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider ${
                            b.status === 'Published'
                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                              : b.status === 'Draft'
                              ? 'bg-amber-500/10 text-amber-400 border border-amber-500/30'
                              : b.status === 'In Review'
                              ? 'bg-blue-500/10 text-blue-400 border border-blue-500/30'
                              : b.status === 'Scheduled'
                              ? 'bg-purple-500/10 text-purple-400 border border-purple-500/30'
                              : 'bg-slate-700/50 text-slate-400 border border-slate-600/50'
                          }`}
                        >
                          {b.status}
                        </span>
                        {b.status === 'Scheduled' && b.scheduledPublishAt && (
                          <p className="text-[10px] text-purple-400/80 mt-0.5 font-mono">
                            {new Date(b.scheduledPublishAt).toLocaleDateString()}
                          </p>
                        )}
                      </td>

                      <td className="py-3.5 px-3 text-center text-slate-300 font-mono font-bold">
                        {b.viewsCount || 0}
                      </td>

                      <td className="py-3.5 px-3">
                        {seoAlert ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-400 bg-amber-400/10 border border-amber-400/20 px-2 py-0.5 rounded-md">
                            <AlertTriangle className="w-3 h-3" /> Needs Attention
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-400 bg-emerald-400/10 border border-emerald-400/20 px-2 py-0.5 rounded-md">
                            <CheckCircle2 className="w-3 h-3" /> Optimized
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-3 text-slate-400 text-[11px] whitespace-nowrap">
                        {new Date(b.updatedAt || b.createdAt).toLocaleDateString()}
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {/* Preview Action */}
                          {b.status === 'Published' ? (
                            <Link
                              href={`/blog-detail/${b.slug}`}
                              target="_blank"
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
                              title="View Public Article"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </Link>
                          ) : (
                            <button
                              onClick={() => handleGeneratePreviewLink(b.id)}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-400 transition-colors"
                              title="Generate Private Preview Link"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {/* Edit Action */}
                          <button
                            onClick={() => handleOpenEdit(b)}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
                            title="Edit Article"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>

                          {/* Duplicate Action */}
                          <button
                            onClick={() => handleQuickAction(b.id, 'duplicate')}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 transition-colors"
                            title="Duplicate as Draft"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>

                          {/* Quick Publish / Archive */}
                          {b.status !== 'Published' ? (
                            <button
                              onClick={() => handleQuickAction(b.id, 'publish')}
                              className="p-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 transition-colors"
                              title="Publish Now"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              onClick={() => handleQuickAction(b.id, 'archive')}
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-amber-400 transition-colors"
                              title="Archive Article"
                            >
                              <Layers className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {/* Schedule Action */}
                          {b.status !== 'Published' && (
                            <button
                              onClick={() => {
                                setScheduleModalBlog(b);
                                setScheduleDateTime(b.scheduledPublishAt ? b.scheduledPublishAt.slice(0, 16) : '');
                              }}
                              className="p-1.5 rounded-lg bg-purple-500/10 hover:bg-purple-500/20 text-purple-400 border border-purple-500/20 transition-colors"
                              title="Schedule Publication"
                            >
                              <Calendar className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {/* Delete Action */}
                          <button
                            onClick={() => setDeleteConfirmId(b.id)}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 transition-colors"
                            title="Delete Article"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ===================== ARTICLE EDITOR (full screen, two columns) ===================== */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-100 text-slate-900" role="dialog" aria-modal="true" aria-label={editingBlog ? `Edit article #${editingBlog.id}` : 'New article'}>
          {/* Top bar */}
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <button type="button" onClick={() => draft.confirmClose(() => setIsModalOpen(false))} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label="Close editor"><X className="h-5 w-5" /></button>
              <div className="min-w-0">
                <h3 className="truncate text-base font-black text-slate-900">{editingBlog ? formData.title || `Article #${editingBlog.id}` : 'New article'}</h3>
                <p className="text-[11px] font-semibold text-slate-500">
                  <span className={`mr-2 inline-flex rounded-full px-2 py-0.5 text-[10px] font-black ${editingBlog?.status === 'Published' ? 'bg-emerald-100 text-emerald-800' : editingBlog?.status === 'Scheduled' ? 'bg-sky-100 text-sky-800' : 'bg-slate-200 text-slate-700'}`}>{editingBlog ? editingBlog.status : 'Not saved'}</span>
                  {editingBlog?.status === 'Scheduled' && editingBlog.scheduledPublishAt ? `Publishes ${new Date(editingBlog.scheduledPublishAt).toLocaleString()}` : formData.readTime}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => { setActiveTab('content'); setPreviewMode(!previewMode); }} className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold ${previewMode ? 'border-purple-600 bg-purple-50 text-purple-800' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>
                <Eye className="h-4 w-4" />{previewMode ? 'Back to editing' : 'Preview'}
              </button>
              {editingBlog && (
                <button type="button" onClick={() => handleGeneratePreviewLink(editingBlog.id)} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50" title="Private link to the saved version">
                  <Share2 className="h-4 w-4" />Preview link
                </button>
              )}
              {(!editingBlog || editingBlog.status === 'Draft' || editingBlog.status === 'In Review' || editingBlog.status === 'Approved') && (
                <button type="button" disabled={isSubmitting} onClick={() => handleSubmit(editingBlog && editingBlog.status !== 'Draft' ? editingBlog.status : 'Draft')} className="rounded-xl border border-purple-700 bg-white px-3 py-2 text-xs font-bold text-purple-800 hover:bg-purple-50 disabled:opacity-50">
                  Save draft
                </button>
              )}
              {editingBlog?.status === 'Published' && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => { if (confirm('Unpublish this article? It is removed from the public blog and saved as a Draft. Its URL stops working until it is published again.')) handleSubmit('Draft'); }}
                  className="rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Unpublish
                </button>
              )}
              {formData.status === 'Scheduled' ? (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    const at = formData.scheduledPublishAt ? new Date(formData.scheduledPublishAt) : null;
                    if (!at || Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) { setFormError('Choose a future publication date and time to schedule this article.'); return; }
                    handleSubmit('Scheduled');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#21164d] px-4 py-2 text-xs font-black text-white hover:bg-[#302064] disabled:opacity-50"
                >
                  {isSubmitting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Calendar className="h-3.5 w-3.5" />}Schedule
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleSubmit(!editingBlog || editingBlog.status === 'Published' || formData.status === 'Published' ? 'Published' : formData.status)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-black text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                >
                  {isSubmitting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5 stroke-[3]" />}
                  {editingBlog?.status === 'Published' ? 'Update' : formData.status === 'Published' || !editingBlog ? 'Publish' : `Save (${formData.status})`}
                </button>
              )}
            </div>
          </header>

          <div className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-[1400px] space-y-4 p-4 sm:p-6">
              <DraftStatusBar draft={draft} isPublished={Boolean(editingBlog && editingBlog.status !== 'Draft')} />
              {formError && (
                <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs font-semibold text-rose-700"><AlertCircle className="h-4 w-4 shrink-0" /><span>{formError}</span></div>
              )}
              {formSuccess && (
                <div role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-semibold text-emerald-800"><CheckCircle2 className="h-4 w-4 shrink-0" /><span>{formSuccess}</span></div>
              )}

              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
                {/* ---------------- Main column ---------------- */}
                <div className="min-w-0 space-y-4">
                  <div className="flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1" role="tablist" aria-label="Article editor sections">
                    {([
                      ['content', 'Content'],
                      ['editorial', 'Editorial'],
                      ['seo', `SEO & social · ${currentSeoScore}%`],
                      ...(editingBlog ? [['revisions', `Revisions (${editingBlog.revisions?.length || 1})`]] : []),
                    ] as Array<[typeof activeTab, string]>).map(([id, label]) => (
                      <button key={id} type="button" role="tab" aria-selected={activeTab === id} onClick={() => { setActiveTab(id); if (id !== 'content') setPreviewMode(false); }} className={`shrink-0 rounded-lg px-3.5 py-2 text-xs font-bold ${activeTab === id ? 'bg-[#21164d] text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{label}</button>
                    ))}
                  </div>

                  {activeTab === 'content' && previewMode && (
                    <div className="rounded-2xl bg-slate-900 p-3">
                      <p className="mb-2 px-1 text-[11px] font-semibold text-slate-300">Preview with the public article design (unsaved changes included)</p>
                      <BlogLivePreview fields={previewFields} />
                    </div>
                  )}

                  {activeTab === 'content' && !previewMode && (
                    <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
                      <div>
                        <label htmlFor="blog-title" className="sr-only">Article title</label>
                        <input
                          id="blog-title"
                          type="text"
                          value={formData.title}
                          onChange={handleTitleChange}
                          placeholder="Article title"
                          className="w-full border-0 border-b border-slate-200 bg-transparent px-0 pb-3 text-2xl font-black text-slate-900 placeholder:text-slate-300 focus:border-purple-600 focus:outline-none focus:ring-0 sm:text-3xl"
                        />
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-semibold">Permalink:</span>
                          <span className="font-mono">/blog-detail/</span>
                          <input
                            type="text"
                            aria-label="URL slug"
                            value={formData.slug}
                            disabled={!isManualSlug}
                            onChange={(e) => setFormData((prev) => ({ ...prev, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, '') }))}
                            className="min-w-[200px] flex-1 rounded-md border border-slate-200 px-2 py-1 font-mono text-xs text-slate-800 disabled:bg-slate-50 disabled:text-slate-500"
                          />
                          <button type="button" onClick={() => setIsManualSlug(!isManualSlug)} className="font-bold text-purple-800 hover:underline">{isManualSlug ? (editingBlog ? 'Lock' : 'Auto from title') : 'Edit'}</button>
                        </div>
                        {editingBlog?.status === 'Published' && isManualSlug && formData.slug !== editingBlog.slug && (
                          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">Changing the slug of a published article changes its public URL. Keep the existing slug unless a redirect is planned.</p>
                        )}
                      </div>

                      {formData.content.trim() && !/<[a-z][\s\S]*>/i.test(formData.content) && (
                        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
                          This article was written as plain text / Markdown. The visual editor shows it as paragraphs; nothing changes until you save. Use the Source view to check the markup before saving.
                        </p>
                      )}
                      <RichEditor label="Article content" value={formData.content} onChange={handleContentChange} placeholder="Write the article…" minHeight={460} />

                      <div>
                        <label htmlFor="blog-excerpt" className="mb-1 block text-xs font-bold text-slate-700">Excerpt <span className="font-semibold text-slate-400">— card and search teaser · {formData.excerpt.length}/300</span></label>
                        <textarea id="blog-excerpt" rows={3} maxLength={300} value={formData.excerpt} onChange={(e) => setFormData({ ...formData, excerpt: e.target.value })} placeholder="One or two sentences on what the reader will learn." className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-purple-600 focus:outline-none focus:ring-2 focus:ring-purple-100" />
                      </div>
                    </div>
                  )}

                  {activeTab === 'editorial' && (
                    <div className="space-y-5 rounded-2xl bg-slate-900 p-5">
                      <BlogEditorialPanel value={editorialForm} onChange={setEditorialForm} sections={contentSections} />
                      <BlogLivePreview fields={previewFields} />
                    </div>
                  )}

                  {activeTab === 'seo' && (
                    <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
                      <div className="flex items-center gap-3">
                        <span className={`flex h-11 w-11 items-center justify-center rounded-xl text-sm font-black ${currentSeoScore >= 80 ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>{currentSeoScore}</span>
                        <div>
                          <h4 className="text-sm font-extrabold text-slate-900">SEO checklist score</h4>
                          <p className="text-xs text-slate-500">Title 20–70 characters, meta description 60–160, focus keyword used in the content, cover image with alt text, and substantial content.</p>
                        </div>
                      </div>
                      <div className="rounded-xl border border-slate-200 p-4">
                        <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">Search result preview</p>
                        <p className="mt-2 truncate text-lg text-[#1a0dab]">{formData.seoTitle || formData.title || 'Article title'}</p>
                        <p className="text-xs text-emerald-800">10qchallenge.tech › blog-detail › {formData.slug || 'article-slug'}</p>
                        <p className="mt-1 line-clamp-2 text-sm text-slate-600">{formData.metaDescription || formData.excerpt || 'Meta description'}</p>
                      </div>
                      <div className="grid gap-4 md:grid-cols-2">
                        <label className="block md:col-span-2"><span className="mb-1 flex justify-between text-xs font-bold text-slate-700">Meta title <span className={formData.seoTitle.length > 60 ? 'text-rose-600' : 'text-slate-400'}>{formData.seoTitle.length}/60</span></span>
                          <input type="text" value={formData.seoTitle} onChange={(e) => setFormData({ ...formData, seoTitle: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-purple-600 focus:outline-none" /></label>
                        <label className="block md:col-span-2"><span className="mb-1 flex justify-between text-xs font-bold text-slate-700">Meta description <span className={formData.metaDescription.length > 160 ? 'text-rose-600' : 'text-slate-400'}>{formData.metaDescription.length}/160</span></span>
                          <textarea rows={3} value={formData.metaDescription} onChange={(e) => setFormData({ ...formData, metaDescription: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-purple-600 focus:outline-none" /></label>
                        <label className="block"><span className="mb-1 block text-xs font-bold text-slate-700">Focus keyword</span>
                          <input type="text" value={formData.focusKeyword} onChange={(e) => setFormData({ ...formData, focusKeyword: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-purple-600 focus:outline-none" /></label>
                        <label className="block"><span className="mb-1 block text-xs font-bold text-slate-700">Canonical URL</span>
                          <input type="text" value={formData.canonicalUrl} onChange={(e) => setFormData({ ...formData, canonicalUrl: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs focus:border-purple-600 focus:outline-none" /></label>
                      </div>
                      <div className="flex flex-wrap gap-6 rounded-xl bg-slate-50 p-4 text-xs font-bold text-slate-700">
                        <label className="flex items-center gap-2"><input type="checkbox" checked={formData.robotsIndex} onChange={(e) => setFormData({ ...formData, robotsIndex: e.target.checked })} />Allow search engines to index</label>
                        <label className="flex items-center gap-2"><input type="checkbox" checked={formData.robotsFollow} onChange={(e) => setFormData({ ...formData, robotsFollow: e.target.checked })} />Follow links</label>
                      </div>
                      <div className="grid gap-4 border-t border-slate-100 pt-5 md:grid-cols-[1fr_260px]">
                        <div className="space-y-4">
                          <label className="block"><span className="mb-1 block text-xs font-bold text-slate-700">Social title</span>
                            <input type="text" value={formData.ogTitle} onChange={(e) => setFormData({ ...formData, ogTitle: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-purple-600 focus:outline-none" /></label>
                          <label className="block"><span className="mb-1 block text-xs font-bold text-slate-700">Social description</span>
                            <textarea rows={2} value={formData.ogDescription} onChange={(e) => setFormData({ ...formData, ogDescription: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-purple-600 focus:outline-none" /></label>
                          <div className="flex flex-wrap items-center gap-2">
                            <button type="button" onClick={() => setBlogImageFor('og')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"><ImageIcon className="h-4 w-4" />Choose social image</button>
                            {formData.ogImage && formData.ogImage !== formData.coverImage && <button type="button" onClick={() => setFormData({ ...formData, ogImage: formData.coverImage })} className="text-xs font-bold text-slate-500 hover:text-purple-800">Use the featured image</button>}
                            <select aria-label="Card type" value={formData.twitterCard} onChange={(e) => setFormData({ ...formData, twitterCard: e.target.value as 'summary' | 'summary_large_image' })} className="rounded-lg border border-slate-300 px-2 py-2 text-xs">
                              <option value="summary_large_image">Large image card</option>
                              <option value="summary">Small card</option>
                            </select>
                          </div>
                        </div>
                        <div className="overflow-hidden rounded-xl border border-slate-200">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {(formData.ogImage || formData.coverImage) ? <img src={formData.ogImage || formData.coverImage} alt="" className="h-32 w-full bg-slate-100 object-cover" /> : <div className="flex h-32 items-center justify-center bg-slate-100 text-xs text-slate-400">No image</div>}
                          <div className="space-y-1 p-3">
                            <p className="font-mono text-[10px] uppercase text-slate-400">10qchallenge.tech</p>
                            <p className="truncate text-xs font-bold text-slate-900">{formData.ogTitle || formData.title || 'Article title'}</p>
                            <p className="line-clamp-2 text-[11px] text-slate-500">{formData.ogDescription || formData.excerpt}</p>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {activeTab === 'revisions' && editingBlog && (
                    <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-5">
                      <p className="mb-2 text-xs text-slate-500">Every save keeps a snapshot. Restoring copies a snapshot into the editor; it is saved only when you save.</p>
                      {(editingBlog.revisions || []).map((rev, idx) => (
                        <div key={rev.revisionId || idx} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3.5">
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs font-bold text-slate-900"><span className="font-mono">{rev.revisionId}</span> <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{rev.status}</span></p>
                            <p className="truncate text-[11px] text-slate-600">{rev.summary || 'Content revision'}</p>
                            <p className="text-[10px] text-slate-400">By {rev.author} · {new Date(rev.timestamp).toLocaleString()}</p>
                          </div>
                          <button type="button" onClick={() => handleRestoreRevision(rev.revisionId)} className="shrink-0 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50">Restore</button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* ---------------- Settings column ---------------- */}
                <aside className="space-y-4 lg:sticky lg:top-0 lg:self-start" aria-label="Article settings">
                  <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">Publish</h4>
                    <label className="block text-xs font-bold text-slate-700">Status
                      <select value={formData.status} onChange={(e) => setFormData({ ...formData, status: e.target.value as BlogStatus })} className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-semibold">
                        {(['Draft', 'In Review', 'Approved', 'Scheduled', 'Published', 'Archived'] as BlogStatus[]).map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </label>
                    {formData.status === 'Scheduled' && (
                      <label className="block text-xs font-bold text-slate-700">Publish on
                        <input
                          type="datetime-local"
                          value={toLocalInput(formData.scheduledPublishAt)}
                          onChange={(e) => setFormData({ ...formData, scheduledPublishAt: e.target.value ? new Date(e.target.value).toISOString() : '' })}
                          className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                        />
                        <span className="mt-1 block text-[11px] font-normal text-slate-500">Published automatically at this time (your local time zone).</span>
                      </label>
                    )}
                    <p className="text-[11px] leading-relaxed text-slate-500">
                      <strong className="text-slate-700">Visibility:</strong> {formData.status === 'Published' ? 'public on /blog' : formData.status === 'Scheduled' ? 'public from the scheduled time' : 'not public (admins only)'}{formData.robotsIndex ? '' : ' · hidden from search engines'}.
                    </p>
                    {editingBlog?.publishedAt && <p className="text-[11px] text-slate-500"><strong className="text-slate-700">First published:</strong> {new Date(editingBlog.publishedAt).toLocaleString()}</p>}
                  </section>

                  <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">Featured image</h4>
                    {formData.coverImage ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={formData.coverImage} alt={formData.coverImageAlt || ''} className="aspect-[16/9] w-full rounded-xl border border-slate-200 bg-slate-100 object-cover" />
                    ) : <div className="flex aspect-[16/9] w-full items-center justify-center rounded-xl border border-dashed border-slate-300 text-xs text-slate-400">No featured image</div>}
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setBlogImageFor('cover')} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"><ImageIcon className="h-4 w-4" />{formData.coverImage ? 'Replace' : 'Choose image'}</button>
                      {formData.coverImage && <button type="button" onClick={() => setFormData({ ...formData, coverImage: '', coverImageAlt: '', coverImageCaption: '' })} className="rounded-lg px-3 py-2 text-xs font-bold text-red-600 hover:bg-red-50">Remove</button>}
                    </div>
                    {formData.coverImage && (
                      <>
                        <label className="block text-xs font-bold text-slate-700">Alt text
                          <input type="text" value={formData.coverImageAlt} onChange={(e) => setFormData({ ...formData, coverImageAlt: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-normal" />
                        </label>
                        <label className="block text-xs font-bold text-slate-700">Caption
                          <input type="text" value={formData.coverImageCaption} onChange={(e) => setFormData({ ...formData, coverImageCaption: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-normal" />
                        </label>
                      </>
                    )}
                  </section>

                  <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">Organisation</h4>
                    <label className="block text-xs font-bold text-slate-700">Category
                      <select value={formData.category} onChange={(e) => setFormData({ ...formData, category: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-normal">
                        {!categories.some((c) => c.name === formData.category) && formData.category && <option value={formData.category}>{formData.category}</option>}
                        {categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                      </select>
                    </label>
                    <label className="block text-xs font-bold text-slate-700">Author
                      <select
                        value={formData.author}
                        onChange={(e) => { const match = authors.find((a) => a.name === e.target.value); setFormData({ ...formData, author: e.target.value, authorId: match?.id || '' }); }}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-normal"
                      >
                        <option value="">10Q Challenge Editorial Team (default)</option>
                        {formData.author && !authors.some((a) => a.name === formData.author) && <option value={formData.author}>{formData.author}</option>}
                        {authors.map((a) => <option key={a.id} value={a.name}>{a.name} ({a.role})</option>)}
                      </select>
                    </label>
                    <label className="block text-xs font-bold text-slate-700">Tags <span className="font-normal text-slate-400">(comma separated; used to relate articles to exam pages)</span>
                      <input type="text" value={formData.tags} onChange={(e) => setFormData({ ...formData, tags: e.target.value })} placeholder="BITSAT, Strategy, Physics" className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-normal" />
                    </label>
                    <label className="block text-xs font-bold text-slate-700">Reading time
                      <input type="text" value={formData.readTime} onChange={(e) => setFormData({ ...formData, readTime: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-normal" />
                    </label>
                  </section>

                  <section className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">Search &amp; social</h4>
                    <p className="truncate text-sm text-[#1a0dab]">{formData.seoTitle || formData.title || 'Meta title'}</p>
                    <p className="line-clamp-2 text-xs text-slate-500">{formData.metaDescription || formData.excerpt || 'Meta description'}</p>
                    <button type="button" onClick={() => { setActiveTab('seo'); setPreviewMode(false); }} className="text-xs font-bold text-purple-800 hover:underline">Edit SEO, canonical and social image ({currentSeoScore}%)</button>
                  </section>
                </aside>
              </div>
            </div>
          </div>
        </div>
      )}
      <MediaLibraryDialog
        open={blogImageFor !== null}
        simple
        title={blogImageFor === 'og' ? 'Social image' : 'Featured image'}
        initial={blogImageFor === 'cover' && formData.coverImage ? { src: formData.coverImage, alt: formData.coverImageAlt } : null}
        onClose={() => setBlogImageFor(null)}
        onSelect={(r) => {
          if (blogImageFor === 'og') setFormData((p) => ({ ...p, ogImage: r.src }));
          else setFormData((p) => ({ ...p, coverImage: r.src, coverImageAlt: r.alt, ogImage: !p.ogImage || p.ogImage === p.coverImage ? r.src : p.ogImage }));
          setBlogImageFor(null);
        }}
      />

      {/* ===================== MEDIA LIBRARY MODAL ===================== */}
      {isMediaModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-4xl shadow-2xl p-6 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <ImageIcon className="w-5 h-5 text-amber-400" />
                <h3 className="text-base font-bold text-slate-100">
                  Media Library ({mediaItems.length} Available Assets)
                </h3>
              </div>
              <button onClick={() => setIsMediaModalOpen(false)} className="text-slate-500 hover:text-slate-300">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="text"
                value={mediaSearch}
                onChange={(e) => setMediaSearch(e.target.value)}
                placeholder="Search media files by name..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-4 py-2 text-xs text-slate-200"
              />
            </div>

            <div className="overflow-y-auto grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3 flex-1 p-1">
              {filteredMedia.map((m) => (
                <div
                  key={m.id}
                  onClick={() => {
                    setFormData((prev) => ({
                      ...prev,
                      coverImage: m.url,
                      coverImageAlt: prev.coverImageAlt || m.altText,
                      ogImage: prev.ogImage || m.url,
                    }));
                    setIsMediaModalOpen(false);
                  }}
                  className="group cursor-pointer bg-slate-950 border border-slate-800 rounded-xl overflow-hidden hover:border-amber-400 transition-all flex flex-col justify-between"
                >
                  <img src={m.url} alt={m.altText} className="w-full h-24 object-cover" />
                  <div className="p-2 space-y-0.5">
                    <p className="text-[10px] font-mono text-slate-300 truncate" title={m.filename}>
                      {m.filename}
                    </p>
                    <span className="text-[9px] text-slate-500">{m.fileSize}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===================== SCHEDULE MODAL ===================== */}
      {scheduleModalBlog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-md shadow-2xl p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-purple-500/10 text-purple-400 flex items-center justify-center">
                <Calendar className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-slate-100">Schedule Publication</h4>
                <p className="text-xs text-slate-500 truncate max-w-[280px]">{scheduleModalBlog.title}</p>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-300">Release Date & Time</label>
              <input
                type="datetime-local"
                value={scheduleDateTime}
                onChange={(e) => setScheduleDateTime(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200"
              />
              <p className="text-[10px] text-slate-500">
                The article will automatically transition to Published when this time arrives.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setScheduleModalBlog(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-slate-200"
              >
                Cancel
              </button>
              <button
                onClick={handleScheduleSubmit}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-purple-500 hover:bg-purple-600 text-white"
              >
                Confirm Schedule
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================== PREVIEW TOKEN MODAL ===================== */}
      {previewTokenUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-lg shadow-2xl p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-400/10 text-amber-400 flex items-center justify-center">
                <Eye className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-slate-100">Private Preview Link Generated</h4>
                <p className="text-xs text-slate-500">Valid for 2 hours &bull; Does not require login</p>
              </div>
            </div>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-amber-400 break-all select-all">
              {previewTokenUrl}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => {
                  navigator.clipboard.writeText(previewTokenUrl);
                  alert('Preview link copied to clipboard!');
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Link</span>
              </button>
              <Link
                href={previewTokenUrl}
                target="_blank"
                onClick={() => setPreviewTokenUrl(null)}
                className="px-4 py-2 rounded-xl text-xs font-black bg-amber-400 hover:bg-amber-500 text-slate-950 flex items-center gap-1.5"
              >
                <span>Open Preview</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </Link>
              <button
                onClick={() => setPreviewTokenUrl(null)}
                className="px-3 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-slate-200"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================== DELETE CONFIRMATION MODAL ===================== */}
      {deleteConfirmId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-rose-500/30 rounded-3xl w-full max-w-sm shadow-2xl p-6 space-y-4 text-center">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <h4 className="text-base font-bold text-slate-100">Permanently Delete Article?</h4>
            <p className="text-xs text-slate-400">
              Are you sure you want to delete article #{deleteConfirmId}? This action cannot be undone. You may choose to Archive it instead.
            </p>
            <div className="flex items-center justify-center gap-2 pt-2">
              <button
                disabled={isDeleting}
                onClick={() => setDeleteConfirmId(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-800 text-slate-400 hover:text-slate-200"
              >
                Cancel
              </button>
              <button
                disabled={isDeleting}
                onClick={handleDelete}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-500 hover:bg-rose-600 text-white flex items-center gap-1.5"
              >
                {isDeleting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete Permanently</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
