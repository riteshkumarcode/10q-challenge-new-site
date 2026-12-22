'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import Player from '@vimeo/player';
import { AlertCircle, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  resolveVimeoPlayback,
  parseVimeoUrl,
  classifyOEmbedStatus,
  vimeoOEmbedUrl,
  VIMEO_ADMIN_MESSAGES,
  VIMEO_STUDENT_MESSAGES,
} from '@/lib/video/vimeo';

export const APPROVED_CUSTOM_EMBED_DOMAINS = [
  'cloudflarestream.com',
  'videodelivery.net',
  'fast.wistia.net',
  'wistia.com',
  'loom.com',
  'www.loom.com',
  'player.vimeo.com',
  'vimeo.com',
  'youtube.com',
  'www.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
  '10qchallenge.tech',
  'cdn.10qchallenge.tech',
  'media.10qchallenge.tech',
  'stream.10qchallenge.tech',
];

export interface UniversalVideoPlayerProps {
  provider?: 'VIMEO' | 'YOUTUBE' | 'CUSTOM' | 'HLS' | string;
  videoId?: string;
  videoUrl?: string;
  title?: string;
  autoPlay?: boolean;
  initialTime?: number;
  onProgress?: (progressPercent: number, currentTime: number) => void;
  onEnded?: () => void;
  className?: string;
  /** Vimeo privacy hash of an unlisted video (from the playback API). */
  vimeoHash?: string | null;
  /** Official embed-player URL resolved by the server (https://player.vimeo.com/video/<id>[?h=…]). */
  embedUrl?: string | null;
  /** 'admin' shows diagnostic detail on playback problems; students get plain messages. */
  audience?: 'student' | 'admin';
}

type VimeoPhase = 'checking' | 'mounting' | 'ready' | 'error';
const VIMEO_READY_TIMEOUT_MS = 30000;
const OEMBED_TIMEOUT_MS = 8000;

export const UniversalVideoPlayer: React.FC<UniversalVideoPlayerProps> = ({
  provider = 'VIMEO',
  videoId = '',
  videoUrl = '',
  title = 'Video Lecture',
  autoPlay = false,
  initialTime = 0,
  onProgress,
  onEnded,
  className = '',
  vimeoHash = null,
  embedUrl = null,
  audience = 'student',
}) => {
  const vimeoFrameRef = useRef<HTMLIFrameElement>(null);
  const vimeoPlayerRef = useRef<Player | null>(null);
  // Callbacks are read through refs so a parent re-render (new inline functions) never tears the
  // player down and rebuilds it in the middle of a lecture.
  const onProgressRef = useRef(onProgress);
  const onEndedRef = useRef(onEnded);
  onProgressRef.current = onProgress;
  onEndedRef.current = onEnded;
  const initialTimeRef = useRef(initialTime);
  initialTimeRef.current = initialTime;
  const html5VideoRef = useRef<HTMLVideoElement | null>(null);
  const youtubeFrameRef = useRef<HTMLIFrameElement | null>(null);

  // Seek requests (e.g. a note's timestamp) arrive as a window event so the player is never
  // remounted: playback position and state are kept, only the time changes.
  useEffect(() => {
    const onSeek = (ev: Event) => {
      const seconds = Number((ev as CustomEvent<{ seconds: number }>).detail?.seconds);
      if (!Number.isFinite(seconds) || seconds < 0) return;
      if (vimeoPlayerRef.current) { vimeoPlayerRef.current.setCurrentTime(seconds).catch(() => {}); return; }
      if (html5VideoRef.current) { html5VideoRef.current.currentTime = seconds; return; }
      const yt = youtubeFrameRef.current?.contentWindow;
      if (yt) yt.postMessage(JSON.stringify({ event: 'command', func: 'seekTo', args: [seconds, true] }), 'https://www.youtube-nocookie.com');
    };
    window.addEventListener('tenq:video-seek', onSeek);
    return () => window.removeEventListener('tenq:video-seek', onSeek);
  }, []);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const normalizedProvider = (provider || 'VIMEO').toUpperCase();

  // Vimeo source: id + privacy hash, resolved with the same rules as the server (old records included).
  const vimeoSource = React.useMemo(() => {
    const fromEmbed = embedUrl ? parseVimeoUrl(embedUrl) : null;
    const base = resolveVimeoPlayback({ vimeoVideoId: videoId, providerVideoId: videoId, videoUrl, vimeoHash: vimeoHash || undefined });
    if (base.ok && fromEmbed && fromEmbed.ok && fromEmbed.id === base.id && fromEmbed.hash && !base.hash) {
      return { ...base, hash: fromEmbed.hash, embedUrl: fromEmbed.embedUrl, watchUrl: fromEmbed.canonicalUrl };
    }
    return base;
  }, [videoId, videoUrl, vimeoHash, embedUrl]);
  const [vimeoPhase, setVimeoPhase] = useState<VimeoPhase>('checking');
  const [vimeoErrorCode, setVimeoErrorCode] = useState<string | null>(null);

  // Clean IDs and URL resolution
  const cleanYouTubeId = (() => {
    const raw = (videoId || '').trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;
    const match = raw.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([\w-]{11})/);
    return match ? match[1] : raw;
  })();

  const cleanStreamUrl = (videoUrl || '').trim();

  // Validate custom domain
  const isCustomDomainApproved = useCallback((urlStr: string): boolean => {
    try {
      const parsed = new URL(urlStr);
      if (parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      return APPROVED_CUSTOM_EMBED_DOMAINS.some(
        (domain) => host === domain || host.endsWith('.' + domain)
      );
    } catch {
      return false;
    }
  }, []);

  // Cleanup effect
  const cleanupPlayers = useCallback(() => {
    if (vimeoPlayerRef.current) {
      try {
        const p = vimeoPlayerRef.current;
        p.pause().catch(() => {});
        p.off('timeupdate'); p.off('ended'); p.off('error');
      } catch {}
      vimeoPlayerRef.current = null;
    }
    if (html5VideoRef.current) {
      try {
        html5VideoRef.current.pause();
        html5VideoRef.current.removeAttribute('src');
        html5VideoRef.current.load();
      } catch {}
      html5VideoRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupPlayers();
    };
  }, [cleanupPlayers]);

  // Provider: VIMEO — official embed player in our own responsive iframe.
  // 1. Ask Vimeo's public oEmbed API whether this link may be embedded here (public, or unlisted with
  //    the right hash). 404 / 403 are reported as clear errors instead of a blank player.
  // 2. Render the iframe (https://player.vimeo.com/video/<id>[?h=<hash>]) and attach the Vimeo SDK to
  //    it; playback counts as available only when the player reports ready() — not when the iframe loads.
  const vimeoKey = vimeoSource.ok ? `${vimeoSource.id}:${vimeoSource.hash || ''}` : '';
  const failVimeo = useCallback((code: string) => {
    setVimeoErrorCode(code);
    setVimeoPhase('error');
    const detail = VIMEO_ADMIN_MESSAGES[code] || code;
    setError(audience === 'admin' ? detail : (VIMEO_STUDENT_MESSAGES[code] || 'The video could not be played.'));
    setIsLoading(false);
  }, [audience]);

  useEffect(() => {
    if (normalizedProvider !== 'VIMEO') return;
    setError(null);
    setVimeoErrorCode(null);
    setIsLoading(true);
    if (!vimeoSource.ok || !vimeoSource.watchUrl) { failVimeo('INVALID_URL'); return; }
    setVimeoPhase('checking');
    let cancelled = false;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl?.abort(), OEMBED_TIMEOUT_MS);
    fetch(vimeoOEmbedUrl(vimeoSource.watchUrl), { signal: ctrl?.signal, credentials: 'omit' })
      .then((res) => {
        if (cancelled) return;
        const status = classifyOEmbedStatus(res.status, !!vimeoSource.hash);
        if (status === 'EMBEDDABLE' || status === 'UNKNOWN') setVimeoPhase('mounting');
        else failVimeo(status);
      })
      .catch(() => {
        // oEmbed unreachable (network, extension): still try the player itself; its own readiness decides.
        if (!cancelled) setVimeoPhase('mounting');
      })
      .finally(() => clearTimeout(timer));
    return () => { cancelled = true; clearTimeout(timer); ctrl?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedProvider, vimeoKey, retryNonce, failVimeo]);

  // Attach once per mounted iframe. Keyed on "iframe shown" (not on the phase itself): the
  // mounting → ready transition must not detach the progress / ended listeners.
  const vimeoFrameShown = vimeoPhase === 'mounting' || vimeoPhase === 'ready';
  useEffect(() => {
    if (normalizedProvider !== 'VIMEO' || !vimeoFrameShown) return;
    const frame = vimeoFrameRef.current;
    if (!frame) return;
    let settled = false;
    let player: Player;
    try {
      player = new Player(frame);
    } catch (err) {
      console.error('[UniversalPlayer] Vimeo player could not be attached', err);
      failVimeo('PLAYER_ERROR');
      return;
    }
    vimeoPlayerRef.current = player;
    // The readiness deadline starts when the (lazy) iframe has actually loaded, so a player that is
    // still off-screen is never reported as failed.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const startDeadline = () => {
      if (timeout || settled) return;
      timeout = setTimeout(() => { if (!settled) { settled = true; failVimeo('PLAYER_TIMEOUT'); } }, VIMEO_READY_TIMEOUT_MS);
    };
    frame.addEventListener('load', startDeadline);
    const mapError = (name?: string) =>
      name === 'PasswordError' ? 'PASSWORD' : name === 'PrivacyError' ? 'RESTRICTED' : name === 'NotFoundError' ? 'NOT_FOUND' : 'PLAYER_ERROR';
    player.ready()
      .then(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        setVimeoPhase('ready');
        setIsLoading(false);
        const t = initialTimeRef.current;
        if (t && t > 0) player.setCurrentTime(t).catch(() => {});
      })
      .catch((err: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        console.error('[UniversalPlayer] Vimeo player not ready', err?.name || err);
        failVimeo(mapError(err?.name));
      });
    player.on('timeupdate', (data: { percent: number; seconds: number }) => {
      onProgressRef.current?.(Math.round(data.percent * 100), data.seconds);
    });
    player.on('ended', () => onEndedRef.current?.());
    player.on('error', (err: any) => {
      console.error('[UniversalPlayer] Vimeo player error', err?.name || err);
      // Playback-time errors (e.g. a password prompt refused) end the session with a clear message.
      if (err?.name && err.name !== 'TypeError') { settled = true; clearTimeout(timeout); failVimeo(mapError(err.name)); }
    });
    return () => {
      settled = true;
      clearTimeout(timeout);
      frame.removeEventListener('load', startDeadline);
      // React owns the iframe (it is removed on unmount / retry); only detach the SDK listeners here.
      // player.destroy() would also remove the iframe from the DOM behind React's back.
      try { player.off('timeupdate'); player.off('ended'); player.off('error'); } catch {}
      if (vimeoPlayerRef.current === player) vimeoPlayerRef.current = null;
    };
  }, [normalizedProvider, vimeoFrameShown, vimeoKey, retryNonce, failVimeo]);

  const vimeoIframeSrc = React.useMemo(() => {
    if (!vimeoSource.ok || !vimeoSource.embedUrl) return null;
    const u = new URL(vimeoSource.embedUrl);
    u.searchParams.set('title', '0');
    u.searchParams.set('byline', '0');
    u.searchParams.set('portrait', '0');
    u.searchParams.set('dnt', '1');
    u.searchParams.set('color', '3f328a');
    // Same embed parameter as Vimeo's official embed code / SDK: without it the player falls back to
    // its legacy message protocol ("playProgress"), and the SDK's timeupdate / ended events never fire.
    u.searchParams.set('app_id', '122963');
    if (autoPlay) u.searchParams.set('autoplay', '1');
    return u.toString();
  }, [vimeoSource, autoPlay]);

  // Provider: YOUTUBE initialization
  useEffect(() => {
    if (normalizedProvider !== 'YOUTUBE') return;
    setIsLoading(true);
    setError(null);

    if (!cleanYouTubeId || !/^[a-zA-Z0-9_-]{11}$/.test(cleanYouTubeId)) {
      setError(`Invalid YouTube Video ID "${cleanYouTubeId}". Must be an 11-character video identifier.`);
      setIsLoading(false);
    }
  }, [normalizedProvider, cleanYouTubeId, retryNonce]);

  // Provider: HLS initialization
  useEffect(() => {
    if (normalizedProvider !== 'HLS') return;
    setIsLoading(true);
    setError(null);

    if (!cleanStreamUrl) {
      setError('HLS stream manifest URL (.m3u8) is required.');
      setIsLoading(false);
      return;
    }

    try {
      const parsed = new URL(cleanStreamUrl);
      if (parsed.protocol !== 'https:') {
        setError('HLS stream must strictly use HTTPS protocol.');
        setIsLoading(false);
        return;
      }
    } catch {
      setError('Malformed HLS stream URL format.');
      setIsLoading(false);
    }
  }, [normalizedProvider, cleanStreamUrl, retryNonce]);

  // Provider: CUSTOM Embed initialization
  useEffect(() => {
    if (normalizedProvider !== 'CUSTOM') return;
    setIsLoading(true);
    setError(null);

    if (!cleanStreamUrl) {
      setError('Custom embed URL is required.');
      setIsLoading(false);
      return;
    }

    if (!isCustomDomainApproved(cleanStreamUrl)) {
      setError(
        'Custom embed blocked: Target domain is not in the approved provider whitelist (Cloudflare Stream, Wistia, Loom, Vimeo, YouTube, 10Q CDN).'
      );
      setIsLoading(false);
    }
  }, [normalizedProvider, cleanStreamUrl, isCustomDomainApproved, retryNonce]);

  const handleRetry = () => {
    cleanupPlayers();
    setError(null);
    setVimeoErrorCode(null);
    setVimeoPhase('checking');
    setIsLoading(true);
    setRetryNonce((prev) => prev + 1);
  };

  const handleHtml5TimeUpdate = () => {
    if (html5VideoRef.current && onProgressRef.current) {
      const current = html5VideoRef.current.currentTime;
      const duration = html5VideoRef.current.duration;
      if (duration && duration > 0) {
        onProgressRef.current(Math.round((current / duration) * 100), current);
      }
    }
  };

  return (
    <div
      className={`relative w-full aspect-[16/9] bg-[#110E23] rounded-2xl overflow-hidden shadow-xl border border-[#2D246B] ${className}`}
    >
      {/* Loading Overlay */}
      {isLoading && !error && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#17152A]/90 text-white gap-3 transition-opacity" role="status" aria-live="polite">
          <Loader2 size={36} className="animate-spin text-[#FF3F68]" />
          <p className="text-xs font-medium text-white/80 tracking-wide">
            Loading video player…
          </p>
        </div>
      )}

      {/* Error Overlay */}
      {error && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#17152A] text-white p-6 text-center space-y-3">
          <div className="p-3 bg-rose-500/10 text-[#FF3F68] rounded-2xl border border-rose-500/20">
            <AlertCircle size={32} />
          </div>
          <h4 className="font-bold text-sm sm:text-base text-white">Playback Error</h4>
          <p className="text-xs text-white/70 max-w-md leading-relaxed" role="alert">{error}</p>
          {audience === 'admin' && vimeoErrorCode && (
            <p className="text-[10px] font-mono text-white/40">Vimeo diagnostic: {vimeoErrorCode}{vimeoSource.ok ? ` · id ${vimeoSource.id}${vimeoSource.hash ? ' · privacy hash present' : ' · no privacy hash'}` : ''}</p>
          )}
          <div className="flex items-center space-x-3 pt-2">
            <button
              onClick={handleRetry}
              className="inline-flex items-center space-x-1.5 px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold rounded-xl transition shadow-md"
            >
              <RefreshCw size={14} />
              <span>Retry Playback</span>
            </button>
          </div>
        </div>
      )}

      {/* Provider A: VIMEO Embed Container */}
      {normalizedProvider === 'VIMEO' && vimeoIframeSrc && (vimeoPhase === 'mounting' || vimeoPhase === 'ready') && (
        <iframe
          key={`${vimeoKey}:${retryNonce}`}
          ref={vimeoFrameRef}
          src={vimeoIframeSrc}
          title={title || 'Video lecture'}
          className="absolute inset-0 w-full h-full border-0"
          allow="autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write"
          allowFullScreen
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
        />
      )}

      {/* Provider B: YOUTUBE Privacy-Enhanced Embed */}
      {normalizedProvider === 'YOUTUBE' && cleanYouTubeId && !error && (
        <iframe
          ref={youtubeFrameRef}
          src={`https://www.youtube-nocookie.com/embed/${cleanYouTubeId}?autoplay=${
            autoPlay ? 1 : 0
          }&rel=0&modestbranding=1&enablejsapi=1${initialTime && initialTime > 0 ? `&start=${Math.floor(initialTime)}` : ''}`}
          title={title}
          className="w-full h-full border-0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          onLoad={() => setIsLoading(false)}
        />
      )}

      {/* Provider C: HLS Stream Player */}
      {normalizedProvider === 'HLS' && cleanStreamUrl && !error && (
        <video
          ref={html5VideoRef}
          src={cleanStreamUrl}
          controls
          playsInline
          autoPlay={autoPlay}
          className="w-full h-full object-contain bg-black"
          onLoadedMetadata={(e) => {
            if (initialTime && initialTime > 0) {
              e.currentTarget.currentTime = initialTime;
            }
            setIsLoading(false);
          }}
          onTimeUpdate={handleHtml5TimeUpdate}
          onEnded={() => onEndedRef.current?.()}
          onError={() => {
            setError('Unable to load HLS media stream. The manifest or network segment may be unavailable.');
            setIsLoading(false);
          }}
        >
          <p className="text-white text-xs p-4">Your browser does not support HTML5 video playback.</p>
        </video>
      )}

      {/* Provider D: CUSTOM Sandboxed Embed */}
      {normalizedProvider === 'CUSTOM' && cleanStreamUrl && !error && isCustomDomainApproved(cleanStreamUrl) && (
        <div className="relative w-full h-full">
          <iframe
            src={cleanStreamUrl}
            title={title}
            className="w-full h-full border-0"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            onLoad={() => setIsLoading(false)}
          />
          <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/60 backdrop-blur-xs text-[10px] text-white/70 flex items-center space-x-1 pointer-events-none">
            <ShieldCheck size={12} className="text-emerald-400" />
            <span>Verified Stream</span>
          </div>
        </div>
      )}
    </div>
  );
};

export default UniversalVideoPlayer;
