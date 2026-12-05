import React, { useState, useRef, useEffect } from 'react';
import { normalizeMediaUrl } from '../services/r2StorageService';
import './CustomAudioPlayer.css';

const CustomAudioPlayer = ({ audioUrl, audioFileName, isYouTubeMusic = false, youtubeVideoId, mediaKey }) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [isLoading, setIsLoading] = useState(false);
  const [audioData, setAudioData] = useState(new Array(14).fill(0));
  const [fetchedYtTitle, setFetchedYtTitle] = useState('');
  // resolvedUrl tracks the current (possibly refreshed) audio source.
  const [resolvedUrl, setResolvedUrl] = useState(() => normalizeMediaUrl(audioUrl));
  const audioRetried = useRef(false);
  const audioRef = useRef(null);
  const youtubePlayerRef = useRef(null);
  const progressRef = useRef(null);
  const animationRef = useRef(null);

  // Sync resolvedUrl when parent passes a new audioUrl (e.g. different message).
  useEffect(() => {
    setResolvedUrl(normalizeMediaUrl(audioUrl));
    audioRetried.current = false;
  }, [audioUrl]);

  const animateVisualization = () => {
    if (isPlaying) {
      setAudioData(prev => prev.map(() => Math.random() * 100));
      animationRef.current = setTimeout(animateVisualization, 130);
    }
  };

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const updateTime = () => setCurrentTime(audio.currentTime);
    const handleLoadedMetadata = () => {
      if (audio.duration && isFinite(audio.duration)) setDuration(audio.duration);
      else setDuration(0);
    };
    const handleEnded = () => setIsPlaying(false);
    const handleLoadStart = () => setIsLoading(true);
    const handleCanPlay = () => setIsLoading(false);
    audio.addEventListener('timeupdate', updateTime);
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('loadstart', handleLoadStart);
    audio.addEventListener('canplay', handleCanPlay);
    return () => {
      audio.removeEventListener('timeupdate', updateTime);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('loadstart', handleLoadStart);
      audio.removeEventListener('canplay', handleCanPlay);
    };
  }, []);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    if (isYouTubeMusic && youtubeVideoId) {
      fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${youtubeVideoId}&format=json`)
        .then(r => r.json())
        .then(d => { if (d && d.title) setFetchedYtTitle(d.title); })
        .catch(() => {});
    }
  }, [isYouTubeMusic, youtubeVideoId]);

  useEffect(() => {
    if (isYouTubeMusic && isPlaying) {
      const interval = setInterval(() => {
        setCurrentTime(prev => {
          const newTime = prev + 1;
          return newTime > duration ? duration : newTime;
        });
      }, 1000);
      return () => clearInterval(interval);
    }
  }, [isYouTubeMusic, isPlaying, duration]);

  useEffect(() => {
    if (isPlaying) animateVisualization();
    else {
      clearTimeout(animationRef.current);
      setAudioData(new Array(14).fill(0));
    }
    return () => clearTimeout(animationRef.current);
  }, [isPlaying]);

  const togglePlay = () => {
    if (isYouTubeMusic && youtubePlayerRef.current) {
      const iframe = youtubePlayerRef.current;
      try {
        if (isPlaying) {
          iframe.contentWindow.postMessage('{"event":"command","func":"pauseVideo","args":""}', '*');
          setIsPlaying(false);
        } else {
          iframe.contentWindow.postMessage('{"event":"command","func":"playVideo","args":""}', '*');
          setIsPlaying(true);
        }
      } catch {
        if (!isPlaying) {
          iframe.src = iframe.src.replace('autoplay=0', 'autoplay=1');
          setIsPlaying(true);
        }
      }
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) { audio.pause(); setIsPlaying(false); }
    else { audio.play(); setIsPlaying(true); }
  };

  const handleProgressClick = (e) => {
    const audio = audioRef.current;
    const bar = progressRef.current;
    if (!audio || !bar || isYouTubeMusic) return;
    const rect = bar.getBoundingClientRect();
    const percent = (e.clientX - rect.left) / rect.width;
    audio.currentTime = percent * duration;
    setCurrentTime(percent * duration);
  };

  const skipForward = () => {
    if (isYouTubeMusic && youtubePlayerRef.current) {
      const nextTime = duration ? Math.min(currentTime + 10, duration) : currentTime + 10;
      setCurrentTime(nextTime);
      try { youtubePlayerRef.current.contentWindow.postMessage(`{"event":"command","func":"seekTo","args":[${nextTime}, true]}`, '*'); } catch {}
      return;
    }
    const a = audioRef.current;
    if (a) a.currentTime = Math.min(a.currentTime + 10, duration);
  };

  const skipBackward = () => {
    if (isYouTubeMusic && youtubePlayerRef.current) {
      const nextTime = Math.max(currentTime - 10, 0);
      setCurrentTime(nextTime);
      try { youtubePlayerRef.current.contentWindow.postMessage(`{"event":"command","func":"seekTo","args":[${nextTime}, true]}`, '*'); } catch {}
      return;
    }
    const a = audioRef.current;
    if (a) a.currentTime = Math.max(a.currentTime - 10, 0);
  };

  const replay = () => {
    if (isYouTubeMusic && youtubePlayerRef.current) {
      setCurrentTime(0);
      try {
        youtubePlayerRef.current.contentWindow.postMessage('{"event":"command","func":"seekTo","args":[0, true]}', '*');
        if (!isPlaying) { youtubePlayerRef.current.contentWindow.postMessage('{"event":"command","func":"playVideo","args":""}', '*'); setIsPlaying(true); }
      } catch {}
      return;
    }
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = 0;
    if (!isPlaying) { a.play(); setIsPlaying(true); }
  };

  const formatTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const progressPercent = duration ? (currentTime / duration) * 100 : 0;

  const displayTitle = isYouTubeMusic
    ? (fetchedYtTitle || (audioFileName && audioFileName !== 'YouTube Music' ? audioFileName : 'YouTube Music'))
    : (audioFileName || 'Audio Track');

  return (
    <div
      className={isYouTubeMusic ? 'youtube-music-player' : 'compact-audio-player'}
      style={isYouTubeMusic ? { color: '#ffffff', WebkitTextFillColor: '#ffffff' } : undefined}
    >

      {/* ── Top Header ── */}
      <div className="player-header-row">
        {isYouTubeMusic ? (
          /* YouTube icon — span background avoids any SVG fill CSS override */
          <span className="player-brand-icon">
            <span style={{
              display:'inline-flex', alignItems:'center', justifyContent:'center',
              width:'15px', height:'11px', background:'#FF0000',
              borderRadius:'3px', flexShrink:0,
            }}>
              <svg viewBox="0 0 10 10" width="7" height="7">
                <path d="M2 1.5l7 3.5-7 3.5z" fill="#ffffff"/>
              </svg>
            </span>
          </span>
        ) : (
          /* Music note icon for MP3 */
          <span className="player-brand-icon">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" style={{display:'block',flexShrink:0}}>
              <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/>
            </svg>
          </span>
        )}
        <span
          className="player-song-title"
          title={displayTitle}
          style={isYouTubeMusic ? { color: '#ffffff', WebkitTextFillColor: '#ffffff' } : undefined}
        >
          {displayTitle}
        </span>
      </div>

      {/* ── Visualizer ── */}
      <div className="audio-visualizer">
        {audioData.map((h, i) => (
          <div key={i} className="visualizer-bar" style={{ height: `${Math.max(h, 8)}%` }}/>
        ))}
      </div>

      {/* ── Progress bar ── */}
      <div className="compact-progress-bar" ref={progressRef} onClick={handleProgressClick}>
        <div className="compact-progress-fill" style={{ width: `${progressPercent}%` }}/>
      </div>

      {/* ── Buttons + Time ── */}
      <div className="compact-controls">
        <button className="compact-btn icon-btn" onClick={replay} title="Replay">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
            <path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/>
          </svg>
        </button>

        <button className="compact-btn icon-btn" onClick={skipBackward} title="-10s">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
            <path d="M11 18V6l-8.5 6 8.5 6zm.5-6l8.5 6V6l-8.5 6z"/>
          </svg>
        </button>

        <button className="compact-btn play-btn" onClick={togglePlay} disabled={isLoading}>
          {isLoading ? (
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
              <path d="M12 4V2A10 10 0 0 0 2 12h2a8 8 0 0 1 8-8z">
                <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.8s" repeatCount="indefinite"/>
              </path>
            </svg>
          ) : isPlaying ? (
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
              <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
              <path d="M8 5v14l11-7z"/>
            </svg>
          )}
        </button>

        <button className="compact-btn icon-btn" onClick={skipForward} title="+10s">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor">
            <path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z"/>
          </svg>
        </button>

        <div
          className="time-info"
          style={isYouTubeMusic ? { color: '#ffffff', WebkitTextFillColor: '#ffffff', fontVariantNumeric: 'tabular-nums' } : { fontVariantNumeric: 'tabular-nums' }}
        >
          <span style={isYouTubeMusic ? { color: '#ffffff', WebkitTextFillColor: '#ffffff' } : undefined}>{formatTime(currentTime)}</span>
          <span className="time-sep" style={isYouTubeMusic ? { color: 'rgba(255,255,255,0.88)', WebkitTextFillColor: 'rgba(255,255,255,0.88)' } : undefined}>/</span>
          <span style={isYouTubeMusic ? { color: '#ffffff', WebkitTextFillColor: '#ffffff' } : undefined}>{formatTime(duration)}</span>
        </div>
      </div>

      {/* ── Volume Row (full width, no overflow) ── */}
      <div className="volume-row">
        <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor" className="vol-icon">
          <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z"/>
        </svg>
        <input
          type="range" min="0" max="1" step="0.05"
          value={volume}
          onChange={(e) => setVolume(parseFloat(e.target.value))}
          className="compact-volume-slider"
        />
      </div>

      {/* Hidden audio/iframe (kept in-bounds at 2px so Chromium does not throttle YouTube playback) */}
      {isYouTubeMusic ? (
        <iframe
          ref={youtubePlayerRef}
          src={`https://www.youtube.com/embed/${youtubeVideoId}?enablejsapi=1&autoplay=0&controls=0&disablekb=1&fs=0&modestbranding=1&playsinline=1&rel=0&showinfo=0&iv_load_policy=3&cc_load_policy=0&loop=1&playlist=${youtubeVideoId}${typeof window !== 'undefined' && window.location?.origin ? `&origin=${encodeURIComponent(window.location.origin)}` : ''}`}
          style={{ width:'2px', height:'2px', position:'absolute', bottom:'0', right:'0', opacity:0.01, pointerEvents:'none', border:'none' }}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          referrerPolicy="strict-origin-when-cross-origin"
          title="YouTube Music Player"
          onLoad={() => { setIsLoading(false); setDuration(180); }}
        />
      ) : (
        <audio ref={audioRef} src={resolvedUrl} preload="metadata"
          style={{display:'none'}}
          onError={() => {
            setIsLoading(false);
            setIsPlaying(false);
            // Signed-URL expiry recovery: extract key from the expired URL's path
            // and fetch a fresh 1-hour signed URL from the getMediaUrl function.
            if (audioRetried.current || isYouTubeMusic) return;
            audioRetried.current = true;
            // Public R2 URLs (public bucket) never expire — skip refresh
            import('../services/r2StorageService')
              .then(({ isPublicR2Url, extractR2Key, getMediaUrl }) => {
                if (isPublicR2Url(resolvedUrl)) return;
                const key = mediaKey || extractR2Key(resolvedUrl);
                if (!key) return;
                getMediaUrl(key)
                  .then(freshUrl => {
                    audioRetried.current = false;
                    setResolvedUrl(freshUrl);
                    const audio = audioRef.current;
                    if (audio) { audio.src = freshUrl; audio.load(); }
                  })
                  .catch(() => {});
              })
              .catch(() => {});
          }}
        />
      )}
    </div>
  );
};

export default CustomAudioPlayer;
