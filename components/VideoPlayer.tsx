import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icons } from './Icon';
import { AlldebridService } from '../services/alldebrid';
import { PlaylistEntry } from '../services/inAppPlayer';
import { WatchHistoryService } from '../services/watchHistory';

interface VideoPlayerProps {
    streamUrl: string;
    filename: string;
    magnetId: number;
    fileIndex: number;
    initialTime?: number;
    playlist?: PlaylistEntry[];
    playlistIndex?: number;
    apiKey?: string;
    tmdbData?: any;
    onClose: () => void;
}

interface CurrentPlaybackItem {
    url: string;
    filename: string;
    magnetId: number;
    fileIndex: number;
    tmdbData?: any;
    startTime: number;
}

const DEFAULT_ERROR_TEXT =
    'Ce fichier utilise un format vidéo ou audio non pris en charge par le navigateur (ex. HEVC/x265, DTS, AC3). Ouvrez-le avec VLC ou copiez le lien.';

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
    streamUrl,
    filename,
    magnetId,
    fileIndex,
    initialTime = 0,
    playlist,
    playlistIndex = 0,
    apiKey = '',
    tmdbData,
    onClose,
}) => {
    const videoRef = useRef<HTMLVideoElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);

    const hasPlaylist = Boolean(playlist && playlist.length > 1);
    const safeInitialIndex = hasPlaylist
        ? Math.min(Math.max(0, playlistIndex), playlist!.length - 1)
        : 0;

    const [index, setIndex] = useState<number>(safeInitialIndex);
    const [currentItem, setCurrentItem] = useState<CurrentPlaybackItem>({
        url: streamUrl,
        filename,
        magnetId,
        fileIndex,
        tmdbData,
        startTime: initialTime,
    });

    // Cached unlocked URLs by playlist index + prefetch dedupe set
    const unlockedUrlsRef = useRef<Map<number, string>>(new Map([[safeInitialIndex, streamUrl]]));
    const prefetchingRef = useRef<Set<number>>(new Set());

    // Per-item timers and one-shot guards
    const resumedItemRef = useRef<boolean>(false);
    const firstPlayingHandledRef = useRef<boolean>(false);
    const lastProgressSaveAtRef = useRef<number>(0);
    const controlsTimeoutRef = useRef<number | null>(null);
    const audioCheckTimerRef = useRef<number | null>(null);
    const videoWidthTimerRef = useRef<number | null>(null);

    // UI States
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(1);
    const [isMuted, setIsMuted] = useState(false);
    const [showControls, setShowControls] = useState(true);
    const [isLoading, setIsLoading] = useState(true);
    const [hasError, setHasError] = useState(false);
    const [errorDetail, setErrorDetail] = useState<string>(DEFAULT_ERROR_TEXT);
    const [noAudioWarning, setNoAudioWarning] = useState(false);
    const [audioBannerDismissed, setAudioBannerDismissed] = useState(false);
    const [playbackRate, setPlaybackRate] = useState(1);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [copied, setCopied] = useState(false);

    const isAndroidBrowser =
        typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

    const clearDiagnosticsTimers = useCallback(() => {
        if (audioCheckTimerRef.current !== null) {
            window.clearTimeout(audioCheckTimerRef.current);
            audioCheckTimerRef.current = null;
        }
        if (videoWidthTimerRef.current !== null) {
            window.clearTimeout(videoWidthTimerRef.current);
            videoWidthTimerRef.current = null;
        }
    }, []);

    const saveItemProgress = useCallback(
        (item: CurrentPlaybackItem, time: number, dur: number) => {
            if (
                item.magnetId === undefined ||
                item.fileIndex === undefined ||
                !Number.isFinite(dur) ||
                dur <= 0 ||
                !Number.isFinite(time)
            ) {
                return;
            }
            WatchHistoryService.saveProgress(
                item.magnetId,
                item.fileIndex,
                item.filename,
                time,
                dur,
                item.tmdbData
            ).catch((err) => {
                console.error('Erreur sauvegarde progression web:', err);
            });
        },
        []
    );

    const handleClose = useCallback(() => {
        const video = videoRef.current;
        if (video && Number.isFinite(video.duration) && video.duration > 0) {
            saveItemProgress(currentItem, video.currentTime, video.duration);
        }
        onClose();
    }, [currentItem, onClose, saveItemProgress]);

    const goTo = useCallback(
        async (targetIdx: number) => {
            if (!playlist || targetIdx < 0 || targetIdx >= playlist.length) return;

            const video = videoRef.current;
            if (video && Number.isFinite(video.duration) && video.duration > 0) {
                saveItemProgress(currentItem, video.currentTime, video.duration);
            }

            clearDiagnosticsTimers();
            setHasError(false);
            setErrorDetail(DEFAULT_ERROR_TEXT);
            setNoAudioWarning(false);
            setAudioBannerDismissed(false);
            setIsLoading(true);
            setCurrentTime(0);
            setDuration(0);

            const entry = playlist[targetIdx];
            let resolvedUrl = unlockedUrlsRef.current.get(targetIdx);

            if (!resolvedUrl) {
                const key = apiKey.trim();
                if (!key || !entry.link) {
                    setErrorDetail('Débridage impossible : clé API ou lien manquant.');
                    setHasError(true);
                    setIsLoading(false);
                    return;
                }
                try {
                    const res = await AlldebridService.unlockLink(key, entry.link);
                    if (res.status === 'success' && res.data?.link) {
                        resolvedUrl = res.data.link;
                        unlockedUrlsRef.current.set(targetIdx, resolvedUrl);
                    } else {
                        setErrorDetail(
                            `Débridage impossible${res.error?.message ? ` : ${res.error.message}` : '.'}`
                        );
                        setHasError(true);
                        setIsLoading(false);
                        return;
                    }
                } catch {
                    setErrorDetail('Débridage impossible : erreur réseau.');
                    setHasError(true);
                    setIsLoading(false);
                    return;
                }
            }

            const existing = WatchHistoryService.getProgress(entry.magnetId, entry.fileIndex);
            setIndex(targetIdx);
            setCurrentItem({
                url: resolvedUrl,
                filename: entry.filename,
                magnetId: entry.magnetId,
                fileIndex: entry.fileIndex,
                tmdbData: entry.tmdbData,
                startTime: existing?.currentTime || 0,
            });
        },
        [apiKey, clearDiagnosticsTimers, currentItem, playlist, saveItemProgress]
    );

    const prefetchNext = useCallback(
        (currentIdx: number) => {
            if (!playlist || !apiKey.trim()) return;
            const nextIdx = currentIdx + 1;
            if (nextIdx >= playlist.length) return;
            if (unlockedUrlsRef.current.has(nextIdx) || prefetchingRef.current.has(nextIdx)) return;

            const nextEntry = playlist[nextIdx];
            if (!nextEntry?.link) return;

            prefetchingRef.current.add(nextIdx);
            AlldebridService.unlockLink(apiKey.trim(), nextEntry.link)
                .then((res) => {
                    if (res.status === 'success' && res.data?.link) {
                        unlockedUrlsRef.current.set(nextIdx, res.data.link);
                    }
                })
                .catch(() => {
                    // Best-effort prefetch
                })
                .finally(() => {
                    prefetchingRef.current.delete(nextIdx);
                });
        },
        [apiKey, playlist]
    );

    // Bind HTML5 video events for the active item
    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;

        resumedItemRef.current = false;
        firstPlayingHandledRef.current = false;
        lastProgressSaveAtRef.current = 0;

        const handleLoadedMetadata = () => {
            setDuration(video.duration);
            if (
                !resumedItemRef.current &&
                currentItem.startTime > 5 &&
                Number.isFinite(video.duration) &&
                currentItem.startTime < video.duration - 10
            ) {
                resumedItemRef.current = true;
                video.currentTime = currentItem.startTime;
            } else {
                resumedItemRef.current = true;
            }
            if (videoWidthTimerRef.current !== null) {
                window.clearTimeout(videoWidthTimerRef.current);
            }
            videoWidthTimerRef.current = window.setTimeout(() => {
                if (video.videoWidth === 0 && !video.paused && !video.ended) {
                    setErrorDetail(DEFAULT_ERROR_TEXT);
                    setHasError(true);
                    setIsLoading(false);
                }
            }, 4000);
            video.play().catch(() => {});
        };

        const handleCanPlay = () => {
            setIsLoading(false);
            video.play().catch(() => {});
        };

        const handlePlayState = () => setIsPlaying(true);

        const handlePauseState = () => {
            setIsPlaying(false);
            if (!video.ended && Number.isFinite(video.duration) && video.duration > 0) {
                saveItemProgress(currentItem, video.currentTime, video.duration);
            }
        };

        const handleTimeUpdate = () => {
            setCurrentTime(video.currentTime);
            const now = Date.now();
            if (
                Number.isFinite(video.duration) &&
                video.duration > 0 &&
                now - lastProgressSaveAtRef.current >= 10000
            ) {
                lastProgressSaveAtRef.current = now;
                saveItemProgress(currentItem, video.currentTime, video.duration);
            }
        };

        const handleDurationChange = () => {
            setDuration(video.duration);
        };

        const handleWaiting = () => setIsLoading(true);

        const handlePlaying = () => {
            setIsLoading(false);
            if (!firstPlayingHandledRef.current) {
                firstPlayingHandledRef.current = true;
                prefetchNext(index);
                if (audioCheckTimerRef.current !== null) {
                    window.clearTimeout(audioCheckTimerRef.current);
                }
                audioCheckTimerRef.current = window.setTimeout(() => {
                    const anyVideo = video as any;
                    const noDecodedAudio =
                        !video.muted &&
                        ((typeof anyVideo.webkitAudioDecodedByteCount === 'number' &&
                            anyVideo.webkitAudioDecodedByteCount === 0 &&
                            video.currentTime > 3) ||
                            anyVideo.mozHasAudio === false);
                    if (noDecodedAudio) {
                        setNoAudioWarning(true);
                    }
                }, 5000);
            }
        };

        const handleEnded = () => {
            if (Number.isFinite(video.duration) && video.duration > 0) {
                saveItemProgress(currentItem, video.duration, video.duration);
            }
            if (playlist && index + 1 < playlist.length) {
                goTo(index + 1);
            } else {
                onClose();
            }
        };

        const handleError = () => {
            console.error('Erreur de décodage vidéo HTML5');
            setErrorDetail(DEFAULT_ERROR_TEXT);
            setHasError(true);
            setIsLoading(false);
        };

        video.addEventListener('loadedmetadata', handleLoadedMetadata);
        video.addEventListener('canplay', handleCanPlay);
        video.addEventListener('play', handlePlayState);
        video.addEventListener('pause', handlePauseState);
        video.addEventListener('timeupdate', handleTimeUpdate);
        video.addEventListener('durationchange', handleDurationChange);
        video.addEventListener('waiting', handleWaiting);
        video.addEventListener('playing', handlePlaying);
        video.addEventListener('ended', handleEnded);
        video.addEventListener('error', handleError);

        video.src = currentItem.url;
        video.load();

        return () => {
            clearDiagnosticsTimers();
            video.removeEventListener('loadedmetadata', handleLoadedMetadata);
            video.removeEventListener('canplay', handleCanPlay);
            video.removeEventListener('play', handlePlayState);
            video.removeEventListener('pause', handlePauseState);
            video.removeEventListener('timeupdate', handleTimeUpdate);
            video.removeEventListener('durationchange', handleDurationChange);
            video.removeEventListener('waiting', handleWaiting);
            video.removeEventListener('playing', handlePlaying);
            video.removeEventListener('ended', handleEnded);
            video.removeEventListener('error', handleError);

            video.removeAttribute('src');
            video.load();
        };
    }, [clearDiagnosticsTimers, currentItem, goTo, index, onClose, playlist, prefetchNext, saveItemProgress]);

    // Handle full screen state change
    useEffect(() => {
        const handleFullscreenChange = () => {
            setIsFullscreen(!!document.fullscreenElement);
        };
        document.addEventListener('fullscreenchange', handleFullscreenChange);
        return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
    }, []);

    const resetControlsTimeout = useCallback(() => {
        setShowControls(true);
        if (controlsTimeoutRef.current !== null) {
            window.clearTimeout(controlsTimeoutRef.current);
        }
        controlsTimeoutRef.current = window.setTimeout(() => {
            if (isPlaying) {
                setShowControls(false);
            }
        }, 3000);
    }, [isPlaying]);

    const togglePlay = useCallback(() => {
        const video = videoRef.current;
        if (!video) return;

        if (isPlaying) {
            video.pause();
        } else {
            video.play().catch(() => {});
        }
    }, [isPlaying]);

    const seekRelative = useCallback((seconds: number) => {
        const video = videoRef.current;
        if (!video || !Number.isFinite(video.duration)) return;
        video.currentTime = Math.max(0, Math.min(video.currentTime + seconds, video.duration));
    }, []);

    const adjustVolume = useCallback(
        (delta: number) => {
            const video = videoRef.current;
            if (!video) return;
            const newVol = Math.max(0, Math.min(volume + delta, 1));
            video.volume = newVol;
            setVolume(newVol);
            setIsMuted(newVol === 0);
        },
        [volume]
    );

    const toggleMute = useCallback(() => {
        const video = videoRef.current;
        if (!video) return;
        const nextMute = !isMuted;
        video.muted = nextMute;
        setIsMuted(nextMute);
    }, [isMuted]);

    const toggleFullscreen = useCallback(() => {
        const container = containerRef.current;
        if (!container) return;

        if (!document.fullscreenElement) {
            container.requestFullscreen().catch(() => {});
        } else {
            document.exitFullscreen();
        }
    }, []);

    // Keyboard shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            const video = videoRef.current;
            if (!video) return;

            resetControlsTimeout();

            switch (e.key.toLowerCase()) {
                case ' ':
                case 'k':
                    e.preventDefault();
                    togglePlay();
                    break;
                case 'arrowleft':
                    e.preventDefault();
                    seekRelative(-10);
                    break;
                case 'arrowright':
                    e.preventDefault();
                    seekRelative(10);
                    break;
                case 'arrowup':
                    e.preventDefault();
                    adjustVolume(0.1);
                    break;
                case 'arrowdown':
                    e.preventDefault();
                    adjustVolume(-0.1);
                    break;
                case 'f':
                    e.preventDefault();
                    toggleFullscreen();
                    break;
                case 'm':
                    e.preventDefault();
                    toggleMute();
                    break;
                case 'n':
                    if (hasPlaylist && index + 1 < playlist!.length) {
                        e.preventDefault();
                        goTo(index + 1);
                    }
                    break;
                case 'p':
                    if (hasPlaylist && index > 0) {
                        e.preventDefault();
                        goTo(index - 1);
                    }
                    break;
                case 'escape':
                    e.preventDefault();
                    if (document.fullscreenElement) {
                        document.exitFullscreen();
                    } else {
                        handleClose();
                    }
                    break;
                default:
                    break;
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [adjustVolume, goTo, handleClose, hasPlaylist, index, playlist, resetControlsTimeout, seekRelative, toggleFullscreen, toggleMute, togglePlay]);

    const handleMouseMove = () => {
        resetControlsTimeout();
    };

    const handleProgressChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const video = videoRef.current;
        if (!video) return;
        const newTime = parseFloat(e.target.value);
        video.currentTime = newTime;
        setCurrentTime(newTime);
    };

    const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const video = videoRef.current;
        if (!video) return;
        const newVol = parseFloat(e.target.value);
        video.volume = newVol;
        setVolume(newVol);
        setIsMuted(newVol === 0);
    };

    const handlePlaybackRateChange = () => {
        const video = videoRef.current;
        if (!video) return;
        const rates = [1, 1.25, 1.5, 1.75, 2];
        const currentIdx = rates.indexOf(playbackRate);
        const nextRate = rates[(currentIdx + 1) % rates.length];
        video.playbackRate = nextRate;
        setPlaybackRate(nextRate);
    };

    const formatTime = (timeInSeconds: number) => {
        if (isNaN(timeInSeconds)) return '00:00';
        const hours = Math.floor(timeInSeconds / 3600);
        const minutes = Math.floor((timeInSeconds % 3600) / 60);
        const seconds = Math.floor(timeInSeconds % 60);

        const pad = (num: number) => num.toString().padStart(2, '0');

        if (hours > 0) {
            return `${hours}:${pad(minutes)}:${pad(seconds)}`;
        }
        return `${pad(minutes)}:${pad(seconds)}`;
    };

    const openVlcAndroid = () => {
        const cleanUrl = currentItem.url.trim();
        const intentUrl = `intent:${cleanUrl}#Intent;action=android.intent.action.VIEW;type=video/*;package=org.videolan.vlc;S.title=${encodeURIComponent(currentItem.filename)};end`;
        window.location.href = intentUrl;
    };

    const openVlcUniversal = () => {
        window.location.href = `vlc://${currentItem.url.trim()}`;
    };

    const copyToClipboard = () => {
        try {
            navigator.clipboard.writeText(currentItem.url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            const textArea = document.createElement('textarea');
            textArea.value = currentItem.url;
            document.body.appendChild(textArea);
            textArea.select();
            try {
                document.execCommand('copy');
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
            } catch (e) {
                console.error('Impossible de copier', e);
            }
            document.body.removeChild(textArea);
        }
    };

    const renderFallbackButtons = (compact: boolean) => {
        const btnClass = compact
            ? 'px-3 py-1.5 rounded-lg text-xs font-semibold transition-all bg-white/10 hover:bg-white/20 text-white'
            : 'w-full py-3 rounded-xl text-sm font-semibold transition-all bg-white/5 hover:bg-white/10 text-gray-200';
        return (
            <>
                {isAndroidBrowser && (
                    <button
                        onClick={openVlcAndroid}
                        className={
                            compact
                                ? 'px-3 py-1.5 rounded-lg text-xs font-bold bg-orange-600 hover:bg-orange-500 text-white'
                                : 'w-full py-3.5 bg-orange-600 hover:bg-orange-500 text-white rounded-2xl font-bold text-sm shadow-lg active:scale-95 transition-all'
                        }
                    >
                        Ouvrir avec VLC (Android)
                    </button>
                )}
                <button onClick={openVlcUniversal} className={btnClass}>
                    Ouvrir avec VLC (vlc://)
                </button>
                <button
                    onClick={copyToClipboard}
                    className={`${btnClass} ${copied ? '!bg-green-600 !text-white' : ''}`}
                >
                    {copied ? 'Lien copié !' : 'Copier le lien'}
                </button>
            </>
        );
    };

    return (
        <div
            ref={containerRef}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => isPlaying && setShowControls(false)}
            className="fixed inset-0 bg-black z-[200] flex items-center justify-center select-none overflow-hidden"
        >
            {/* Élément HTML5 Video */}
            <video
                ref={videoRef}
                onClick={togglePlay}
                className="w-full h-full object-contain cursor-pointer"
                playsInline
            />

            {/* Bannière son manquant */}
            {noAudioWarning && !audioBannerDismissed && !hasError && (
                <div className="fixed top-4 left-4 right-4 z-50 mx-auto max-w-3xl bg-amber-950/95 border border-amber-500/40 text-amber-100 rounded-2xl px-4 py-3 shadow-2xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="flex items-start gap-2.5 text-xs sm:text-sm">
                        <Icons.VolumeX size={18} className="text-amber-400 shrink-0 mt-0.5" />
                        <span>
                            Aucun son détecté : la piste audio de ce fichier n&apos;est pas prise en charge par ce navigateur.
                        </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {renderFallbackButtons(true)}
                        <button
                            onClick={() => setAudioBannerDismissed(true)}
                            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white"
                            title="Fermer l'avertissement"
                        >
                            <Icons.X size={14} />
                        </button>
                    </div>
                </div>
            )}

            {/* Spinner de Chargement */}
            {isLoading && !hasError && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/40 z-30 pointer-events-none">
                    <div className="w-16 h-16 border-4 border-brand-accent/20 border-t-brand-accent rounded-full animate-spin"></div>
                </div>
            )}

            {/* ÉCRAN D'ERREUR CODEC / FALLBACK VLC */}
            {hasError && (
                <div className="absolute inset-0 flex items-center justify-center bg-brand-900/95 z-40 p-6 text-center animate-fade-in">
                    <div className="max-w-md w-full bg-brand-800/80 backdrop-blur-xl border border-white/10 rounded-3xl p-8 shadow-2xl">
                        <div className="w-16 h-16 bg-orange-500/20 text-orange-500 rounded-2xl flex items-center justify-center mx-auto mb-6">
                            <Icons.AlertCircle size={36} />
                        </div>
                        <h3 className="text-xl font-bold text-white mb-2">
                            Lecture impossible dans le navigateur
                        </h3>
                        <p className="text-text-secondary text-sm mb-6 leading-relaxed">
                            {errorDetail}
                        </p>
                        <div className="space-y-3">
                            {renderFallbackButtons(false)}
                            <button
                                onClick={handleClose}
                                className="w-full py-2.5 text-text-muted hover:text-text-secondary text-xs transition-colors"
                            >
                                Fermer
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* CONTROLES DE LECTURE (GLASSMORPHISM) */}
            <div
                className={`absolute inset-x-0 bottom-0 p-6 md:p-8 flex flex-col space-y-4 bg-gradient-to-t from-black/90 via-black/40 to-transparent transition-opacity duration-300 z-20 ${
                    showControls ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
            >
                {/* Ligne 1 : Nom de la vidéo et bouton fermer */}
                <div className="flex items-center justify-between text-white mb-2">
                    <div className="flex items-center space-x-3 min-w-0 mr-4">
                        <button
                            onClick={handleClose}
                            className="p-2 bg-white/10 hover:bg-white/20 rounded-full transition-colors shrink-0"
                            title="Fermer"
                        >
                            <Icons.ChevronLeft size={24} />
                        </button>
                        <h2 className="font-semibold text-sm md:text-base truncate drop-shadow-md">
                            {currentItem.filename}
                        </h2>
                        {hasPlaylist && (
                            <span className="text-xs font-bold text-brand-accent bg-brand-accent/15 px-2.5 py-0.5 rounded-full shrink-0">
                                Fichier {index + 1}/{playlist!.length}
                            </span>
                        )}
                    </div>

                    <div className="flex items-center space-x-2">
                        <button
                            onClick={isAndroidBrowser ? openVlcAndroid : openVlcUniversal}
                            className="flex items-center space-x-1.5 px-3 py-1.5 bg-orange-600/90 hover:bg-orange-500 text-xs font-bold rounded-lg border border-orange-500/20 shadow"
                            title="Ouvrir avec VLC"
                        >
                            <Icons.ExternalLink size={12} />
                            <span className="hidden sm:inline">VLC</span>
                        </button>
                    </div>
                </div>

                {/* Ligne 2 : Barre de progression */}
                <div className="flex items-center space-x-4">
                    <span className="text-xs font-medium font-mono text-gray-300 w-12 text-right">
                        {formatTime(currentTime)}
                    </span>
                    <input
                        type="range"
                        min={0}
                        max={duration || 100}
                        value={currentTime}
                        onChange={handleProgressChange}
                        className="flex-1 accent-brand-accent bg-white/20 h-1 rounded-full cursor-pointer hover:h-1.5 transition-all"
                    />
                    <span className="text-xs font-medium font-mono text-gray-300 w-12">
                        {formatTime(duration)}
                    </span>
                </div>

                {/* Ligne 3 : Contrôles de lecture */}
                <div className="flex items-center justify-between">
                    {/* Partie gauche : Précédent, Play/Pause, reculer/avancer, Suivant */}
                    <div className="flex items-center space-x-4 md:space-x-6 text-white">
                        {hasPlaylist && (
                            <button
                                onClick={() => goTo(index - 1)}
                                disabled={index === 0}
                                className="hover:text-brand-accent transition-colors p-1 disabled:opacity-30"
                                title="Fichier précédent (P)"
                            >
                                <Icons.SkipBack size={18} />
                            </button>
                        )}

                        <button
                            onClick={() => seekRelative(-10)}
                            className="hover:text-brand-accent transition-colors p-1"
                            title="-10s"
                        >
                            <span className="text-xs font-bold leading-none flex items-center justify-center w-8 h-8 rounded-full border border-white/10 hover:bg-white/5">
                                -10
                            </span>
                        </button>

                        <button
                            onClick={togglePlay}
                            className="bg-brand-accent text-black p-3.5 rounded-2xl hover:scale-105 active:scale-95 transition-all shadow-lg shadow-brand-glow"
                            title={isPlaying ? 'Pause' : 'Lecture'}
                        >
                            {isPlaying ? (
                                <Icons.Pause size={16} fill="currentColor" />
                            ) : (
                                <Icons.Play size={16} fill="currentColor" className="ml-0.5" />
                            )}
                        </button>

                        <button
                            onClick={() => seekRelative(10)}
                            className="hover:text-brand-accent transition-colors p-1"
                            title="+10s"
                        >
                            <span className="text-xs font-bold leading-none flex items-center justify-center w-8 h-8 rounded-full border border-white/10 hover:bg-white/5">
                                +10
                            </span>
                        </button>

                        {hasPlaylist && (
                            <button
                                onClick={() => goTo(index + 1)}
                                disabled={index + 1 >= playlist!.length}
                                className="hover:text-brand-accent transition-colors p-1 disabled:opacity-30"
                                title="Fichier suivant (N)"
                            >
                                <Icons.SkipForward size={18} />
                            </button>
                        )}
                    </div>

                    {/* Partie droite : Volume, Vitesse, Plein écran */}
                    <div className="flex items-center space-x-6 text-white">
                        {/* Contrôle de volume */}
                        <div className="flex items-center space-x-2 group/volume">
                            <button
                                onClick={toggleMute}
                                className="hover:text-brand-accent transition-colors"
                                title={isMuted ? 'Activer le son' : 'Couper le son'}
                            >
                                {isMuted ? <Icons.VolumeX size={20} /> : <Icons.Volume2 size={20} />}
                            </button>
                            <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.05}
                                value={isMuted ? 0 : volume}
                                onChange={handleVolumeChange}
                                className="w-0 opacity-0 group-hover/volume:w-16 group-hover/volume:opacity-100 accent-brand-accent h-1 rounded-full cursor-pointer transition-all duration-300"
                            />
                        </div>

                        {/* Vitesse de lecture */}
                        <button
                            onClick={handlePlaybackRateChange}
                            className="text-xs font-bold bg-white/10 hover:bg-white/20 px-3 py-1.5 rounded-lg border border-white/10 hover:border-white/20 tracking-wider"
                            title="Vitesse de lecture"
                        >
                            {playbackRate === 1 ? '1.0x' : `${playbackRate}x`}
                        </button>

                        {/* Plein écran */}
                        <button
                            onClick={toggleFullscreen}
                            className="hover:text-brand-accent transition-colors"
                            title={isFullscreen ? 'Quitter le plein écran' : 'Plein écran'}
                        >
                            {isFullscreen ? <Icons.Minimize size={20} /> : <Icons.Maximize size={20} />}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
