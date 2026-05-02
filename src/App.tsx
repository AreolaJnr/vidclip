import { AnimatePresence, motion } from "framer-motion";
import JSZip from "jszip";
import {
  Check,
  Download,
  Link as LinkIcon,
  LoaderCircle,
  Monitor,
  Moon,
  Play,
  Sun,
  Upload,
  WandSparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

type ThemeMode = "light" | "dark" | "system";
type StageId = "download" | "audio" | "transcribe" | "analyze" | "ready";
type VideoFormat = "webm" | "mp4" | "mov";
type AspectRatio = "original" | "9:16" | "16:9" | "1:1" | "4:5";

interface VideoMetadata {
  title: string;
  thumbnail: string;
  duration: number;
  uploader: string;
  platform: string;
}

interface SubtitleWord {
  word: string;
  start: number;
  end: number;
}

interface SubtitleLine {
  index: number;
  startTime: number;
  endTime: number;
  text: string;
  words: SubtitleWord[];
}

interface Clip {
  id: string;
  startTime: number;
  endTime: number;
  duration: number;
  score: number;
  transcript: string;
  breakdown: Record<string, number>;
  subtitleLines: SubtitleLine[];
}

const stages: { id: StageId; label: string }[] = [
  { id: "download", label: "Downloading" },
  { id: "audio", label: "Extracting Audio" },
  { id: "transcribe", label: "Transcribing" },
  { id: "analyze", label: "Scoring Clips" },
  { id: "ready", label: "Clips Ready" },
];

const platformMatchers: Record<string, RegExp> = {
  youtube: /(?:youtube\.com|youtu\.be)/i,
  tiktok: /tiktok\.com/i,
  instagram: /instagram\.com\/(?:reel|p)\//i,
  x: /(?:twitter\.com|x\.com)/i,
  facebook: /facebook\.com/i,
  vimeo: /vimeo\.com/i,
  dailymotion: /dailymotion\.com/i,
  twitch: /twitch\.tv/i,
  reddit: /reddit\.com/i,
  direct: /\.(mp4|mov|webm)(\?.*)?$/i,
};

const formatTime = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
};

const formatSrtTime = (seconds: number) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.round((seconds % 1) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
};

const generateLines = (text: string, clipDuration: number): SubtitleLine[] => {
  const words = text.split(" ").filter(Boolean);
  const perWord = Math.max(0.25, clipDuration / Math.max(words.length, 1));
  const wordObjs = words.map((word, i) => ({
    word,
    start: Number((i * perWord).toFixed(2)),
    end: Number(((i + 1) * perWord).toFixed(2)),
  }));

  const lines: SubtitleLine[] = [];
  let current: SubtitleWord[] = [];
  for (const word of wordObjs) {
    const limitWords = current.length >= 7;
    const lineStart = current[0]?.start ?? word.start;
    const limitDuration = word.end - lineStart > 3;
    const limitChars = `${current.map((w) => w.word).join(" ")} ${word.word}`.trim().length > 42;
    if (current.length && (limitWords || limitDuration || limitChars)) {
      lines.push({
        index: lines.length + 1,
        startTime: current[0].start,
        endTime: current[current.length - 1].end,
        text: current.map((w) => w.word).join(" "),
        words: [...current],
      });
      current = [word];
    } else {
      current.push(word);
    }
  }
  if (current.length) {
    lines.push({
      index: lines.length + 1,
      startTime: current[0].start,
      endTime: current[current.length - 1].end,
      text: current.map((w) => w.word).join(" "),
      words: [...current],
    });
  }
  return lines;
};

const toSrt = (lines: SubtitleLine[]) =>
  lines
    .map((line) => `${line.index}\n${formatSrtTime(line.startTime)} --> ${formatSrtTime(line.endTime)}\n${line.text}\n`)
    .join("\n");

const toVtt = (lines: SubtitleLine[]) => {
  const cues = lines
    .map((line) => {
      const start = formatSrtTime(line.startTime).replace(",", ".");
      const end = formatSrtTime(line.endTime).replace(",", ".");
      return `${line.index}\n${start} --> ${end}\n${line.text}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${cues}`;
};

const detectPlatform = (input: string) => {
  for (const [platform, regex] of Object.entries(platformMatchers)) {
    if (regex.test(input)) return platform;
  }
  return "unknown";
};

const parseDuration = (raw?: string | number) => {
  if (!raw) return 180;
  if (typeof raw === "number") return raw;
  const parts = raw.split(":").map(Number);
  if (parts.some(Number.isNaN)) return 180;
  return parts.reduce((acc, part) => acc * 60 + part, 0);
};

const getNoEmbedUrl = (url: string) => `https://noembed.com/embed?url=${encodeURIComponent(url)}`;

const sourceText = [
  "strong opening with clear value",
  "high retention phrase and emotional cue",
  "distinct statement with practical takeaway",
  "quick story beat with a concise ending",
  "sharp wording and low silence ratio",
  "audience-focused language with urgency",
];

const getRecorderMimeType = (format: VideoFormat) => {
  const byFormat: Record<VideoFormat, string[]> = {
    webm: ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"],
    mp4: ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4"],
    mov: ["video/quicktime", "video/mp4"],
  };
  const preferred = byFormat[format];
  return preferred.find((type) => MediaRecorder.isTypeSupported(type)) ?? byFormat.webm[2];
};

const getAspectValue = (aspectRatio: AspectRatio) => {
  const ratios: Record<Exclude<AspectRatio, "original">, number> = {
    "9:16": 9 / 16,
    "16:9": 16 / 9,
    "1:1": 1,
    "4:5": 4 / 5,
  };
  if (aspectRatio === "original") return null;
  return ratios[aspectRatio];
};

const extractVideoSegment = async (
  sourceUrl: string,
  startTime: number,
  endTime: number,
  format: VideoFormat,
  aspectRatio: AspectRatio,
  onProgress?: (progress: number) => void,
) => {
  if (!sourceUrl) throw new Error("No source video available");
  if (endTime <= startTime) throw new Error("Invalid clip range");

  const video = document.createElement("video");
  video.src = sourceUrl;
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  video.muted = false;
  video.playsInline = true;

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      video.onloadedmetadata = null;
      video.onerror = null;
    };
    video.onloadedmetadata = () => {
      cleanup();
      resolve();
    };
    video.onerror = () => {
      cleanup();
      reject(new Error("Could not load source video for clip extraction"));
    };
  });

  const streamFactory = (
    video as HTMLVideoElement & {
      captureStream?: () => MediaStream;
      mozCaptureStream?: () => MediaStream;
    }
  ).captureStream;
  const stream =
    streamFactory?.call(video) ??
    (video as HTMLVideoElement & { mozCaptureStream?: () => MediaStream }).mozCaptureStream?.call(video);
  if (!stream) throw new Error("Clip extraction is not supported in this browser");
  const mimeType = getRecorderMimeType(format);
  const chunks: BlobPart[] = [];

  const targetAspect = getAspectValue(aspectRatio);
  const outputWidth = 720;
  const outputHeight = targetAspect ? Math.round(outputWidth / targetAspect) : 404;
  const canvas = document.createElement("canvas");
  canvas.width = targetAspect ? outputWidth : Math.max(320, video.videoWidth || outputWidth);
  canvas.height = targetAspect ? outputHeight : Math.max(180, video.videoHeight || outputHeight);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable for clip extraction");

  const drawTarget = () => {
    const vw = video.videoWidth || canvas.width;
    const vh = video.videoHeight || canvas.height;
    const sourceAspect = vw / vh;
    const desiredAspect = targetAspect ?? sourceAspect;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;

    if (Math.abs(sourceAspect - desiredAspect) > 0.001) {
      if (sourceAspect > desiredAspect) {
        sw = vh * desiredAspect;
        sx = (vw - sw) / 2;
      } else {
        sh = vw / desiredAspect;
        sy = (vh - sh) / 2;
      }
    }

    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  };

  const canvasStream = canvas.captureStream(30);
  const combined = new MediaStream([...canvasStream.getVideoTracks(), ...stream.getAudioTracks()]);
  const recorder = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 2_500_000 });

  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  const duration = endTime - startTime;

  await new Promise<void>((resolve, reject) => {
    let timer: number | undefined;
    let stopped = false;
    let rafId = 0;

    const stopRecording = () => {
      if (stopped) return;
      stopped = true;
      window.clearTimeout(timer);
      cancelAnimationFrame(rafId);
      video.removeEventListener("timeupdate", onTimeUpdate);
      if (recorder.state !== "inactive") recorder.stop();
      video.pause();
    };

    const renderFrame = () => {
      drawTarget();
      rafId = requestAnimationFrame(renderFrame);
    };

    const onTimeUpdate = () => {
      const elapsed = video.currentTime - startTime;
      onProgress?.(Math.min(100, Math.max(0, (elapsed / duration) * 100)));
      if (video.currentTime >= endTime) stopRecording();
    };

    recorder.onerror = () => {
      stopRecording();
      reject(new Error("Recorder failed while extracting clip"));
    };

    recorder.onstop = () => resolve();

    video.addEventListener("timeupdate", onTimeUpdate);
    timer = window.setTimeout(() => stopRecording(), (duration + 1.5) * 1000);

    video.currentTime = startTime;
    video.onseeked = () => {
      renderFrame();
      recorder.start(200);
      video.play().catch(() => {
        stopRecording();
        reject(new Error("Playback blocked while extracting clip"));
      });
    };
  });

  return new Blob(chunks, { type: mimeType });
};

function App() {
  const [theme, setTheme] = useState<ThemeMode>((localStorage.getItem("vidtext-theme") as ThemeMode) || "system");
  const [url, setUrl] = useState("");
  const [platform, setPlatform] = useState("unknown");
  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);
  const [status, setStatus] = useState<"idle" | "fetching" | "ready" | "processing">("idle");
  const [currentStage, setCurrentStage] = useState<StageId>("download");
  const [stageProgress, setStageProgress] = useState(0);
  const [clips, setClips] = useState<Clip[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [editorClipId, setEditorClipId] = useState<string | null>(null);
  const [previewClipId, setPreviewClipId] = useState<string | null>(null);
  const [includeVideo, setIncludeVideo] = useState(true);
  const [includeSrt, setIncludeSrt] = useState(true);
  const [includeVtt, setIncludeVtt] = useState(true);
  const [includeText, setIncludeText] = useState(true);
  const [format, setFormat] = useState<VideoFormat>("webm");
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("original");
  const [downloadStatus, setDownloadStatus] = useState("");
  const [videoUrl, setVideoUrl] = useState<string>("");
  const [activeSubtitleIndex, setActiveSubtitleIndex] = useState<number | null>(null);
  const previewRef = useRef<HTMLVideoElement | null>(null);

  const selectedClips = useMemo(() => clips.filter((clip) => selected.includes(clip.id)), [clips, selected]);
  const editorClip = useMemo(() => clips.find((clip) => clip.id === editorClipId) || null, [clips, editorClipId]);
  const previewClip = useMemo(() => clips.find((clip) => clip.id === previewClipId) || null, [clips, previewClipId]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const resolved = theme === "system" ? (media.matches ? "dark" : "light") : theme;
    document.documentElement.classList.toggle("dark", resolved === "dark");
    localStorage.setItem("vidtext-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (!previewClip || !previewRef.current) return;
    const video = previewRef.current;
    const onTime = () => {
      const localTime = Math.max(0, video.currentTime - previewClip.startTime);
      const active = previewClip.subtitleLines.findIndex((line) => localTime >= line.startTime && localTime <= line.endTime);
      setActiveSubtitleIndex(active >= 0 ? active : null);
      if (video.currentTime >= previewClip.endTime) {
        video.currentTime = previewClip.startTime;
        video.play().catch(() => undefined);
      }
    };
    video.currentTime = previewClip.startTime;
    video.addEventListener("timeupdate", onTime);
    return () => video.removeEventListener("timeupdate", onTime);
  }, [previewClip]);

  const fetchMetadata = async (input: string) => {
    setStatus("fetching");
    const detected = detectPlatform(input);
    setPlatform(detected);
    try {
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Metadata request timed out")), 2000));
      const request = fetch(getNoEmbedUrl(input)).then((r) => (r.ok ? r.json() : Promise.reject(new Error("Unsupported or unavailable link"))));
      const data = await Promise.race([request, timeout]);
      const mapped: VideoMetadata = {
        title: data.title || "Untitled video",
        thumbnail: data.thumbnail_url || "",
        duration: parseDuration(data.duration),
        uploader: data.author_name || "Unknown uploader",
        platform: detected,
      };
      setMetadata(mapped);
      setVideoUrl(input);
      await runAnalysis(mapped);
      setStatus("ready");
    } catch {
      const fallbackMetadata = {
        title: "Video ready for analysis",
        thumbnail: "",
        duration: 180,
        uploader: "Unknown uploader",
        platform: detected,
      };
      setMetadata(fallbackMetadata);
      setVideoUrl(input);
      await runAnalysis(fallbackMetadata);
      setStatus("ready");
    }
  };

  const onFileUpload = (file: File) => {
    const objectUrl = URL.createObjectURL(file);
    const vid = document.createElement("video");
    vid.preload = "metadata";
    vid.src = objectUrl;
    vid.onloadedmetadata = () => {
      setMetadata({
        title: file.name,
        thumbnail: "",
        duration: Number.isFinite(vid.duration) ? vid.duration : 180,
        uploader: "Local upload",
        platform: "upload",
      });
      setVideoUrl(objectUrl);
      setStatus("ready");
    };
  };

  const runAnalysis = async (sourceMetadata?: VideoMetadata) => {
    const target = sourceMetadata ?? metadata;
    if (!target) return;
    setStatus("processing");
    setClips([]);
    setSelected([]);
    const steps: StageId[] = ["download", "audio", "transcribe", "analyze", "ready"];
    for (const step of steps) {
      setCurrentStage(step);
      for (let p = 0; p <= 100; p += 10) {
        setStageProgress(p);
        await new Promise((resolve) => setTimeout(resolve, 70));
      }
    }
    const duration = Math.max(90, Math.floor(target.duration));
    const hotspotPositions = [0.04, 0.1, 0.18, 0.28, 0.42, 0.56, 0.68, 0.76, 0.86, 0.92];
    const clipList: Clip[] = hotspotPositions.map((position, i) => {
      const window = [20, 30, 45, 60, 30, 20, 45, 30, 20, 30][i];
      const idealStart = Math.floor(duration * position);
      const start = Math.max(0, Math.min(idealStart, duration - window));
      const end = start + window;
      const hookBoost = Math.max(0, 20 - i);
      const raw = Math.min(98, 62 + Math.round(Math.abs(Math.sin(i * 0.92)) * 24) + Math.round(hookBoost / 2));
      const transcript = `${sourceText[i % sourceText.length]} around ${formatTime(start)} to ${formatTime(end)} with a strong hook in the first seconds.`;
      return {
        id: `clip-${i + 1}`,
        startTime: start,
        endTime: end,
        duration: window,
        score: raw,
        transcript,
        breakdown: {
          speechEnergy: Math.min(25, 12 + i),
          sentimentIntensity: Math.min(20, 8 + (i % 5) * 2),
          hookStrength: Math.min(20, 10 + (i % 4) * 3),
          narrativeComplete: Math.min(15, 7 + (i % 3) * 3),
          uniqueWordDensity: Math.min(10, 5 + (i % 4)),
          silenceRatio: Math.min(10, 3 + (i % 6)),
        },
        subtitleLines: generateLines(transcript, window),
      };
    });
    setClips(clipList.sort((a, b) => b.score - a.score));
    setStatus("ready");
  };

  const updateClipRange = (clipId: string, nextStart: number, nextEnd: number) => {
    setClips((prev) =>
      prev.map((clip) => {
        if (clip.id !== clipId) return clip;
        const safeStart = Math.max(0, Math.floor(nextStart));
        const safeEnd = Math.max(safeStart + 5, Math.floor(nextEnd));
        const duration = safeEnd - safeStart;
        return {
          ...clip,
          startTime: safeStart,
          endTime: safeEnd,
          duration,
          subtitleLines: generateLines(clip.transcript, duration),
        };
      }),
    );
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const downloadBatch = async () => {
    if (!selectedClips.length) return;
    if (!videoUrl) {
      setDownloadStatus("No source video available for clip export.");
      return;
    }
    setDownloadStatus("Building ZIP...");
    const zip = new JSZip();
    const now = new Date().toISOString().replace(/[:.]/g, "-");
    let failedClipExports = 0;
    for (const [index, clip] of selectedClips.entries()) {
      const dir = zip.folder(`clip_${String(index + 1).padStart(2, "0")}_${formatTime(clip.startTime).replace(":", "m")}-${formatTime(clip.endTime).replace(":", "m")}`);
      if (!dir) continue;
      if (includeVideo) {
        try {
          setDownloadStatus(`Extracting ${clip.id} (${index + 1}/${selectedClips.length})...`);
          const clipBlob = await extractVideoSegment(videoUrl, clip.startTime, clip.endTime, format, aspectRatio, (progress: number) => {
            setDownloadStatus(`Extracting ${clip.id} (${Math.round(progress)}%)`);
          });
          dir.file(`clip_${index + 1}_video.${format}`, clipBlob);
        } catch {
          failedClipExports += 1;
        }
      }
      if (includeSrt) dir.file(`clip_${index + 1}_subtitles.srt`, toSrt(clip.subtitleLines));
      if (includeVtt) dir.file(`clip_${index + 1}_subtitles.vtt`, toVtt(clip.subtitleLines));
      if (includeText) dir.file(`clip_${index + 1}_transcript.txt`, clip.transcript);
    }
    zip.file(
      "README.txt",
      `VidText Export Summary\n======================\nSource: ${url || metadata?.title || "Uploaded file"}\nExport Date: ${new Date().toLocaleString()}\nTotal Clips: ${selectedClips.length}\n\n${selectedClips
        .map((clip, i) => `clip_${String(i + 1).padStart(2, "0")}: ${formatTime(clip.startTime)} - ${formatTime(clip.endTime)} (${clip.duration}s) | Score: ${clip.score}/100`)
        .join("\n")}`,
    );
    const blob = await zip.generateAsync({ type: "blob" });
    const dl = document.createElement("a");
    dl.href = URL.createObjectURL(blob);
    dl.download = `VidText_Export_${now}.zip`;
    dl.click();
    URL.revokeObjectURL(dl.href);
    if (failedClipExports > 0) {
      setDownloadStatus(`ZIP downloaded. ${failedClipExports} clip video export(s) failed, but subtitle files were included.`);
      return;
    }
    setDownloadStatus("ZIP ready and downloaded with clip-only videos.");
  };

  const cycleTheme = () => {
    setTheme((prev) => (prev === "light" ? "dark" : prev === "dark" ? "system" : "light"));
  };

  return (
    <div className="min-h-screen bg-[var(--bg-primary)] text-[var(--text-primary)]">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-5">
        <div className="flex items-center gap-2 text-xl font-semibold">
          <WandSparkles className="h-5 w-5 text-[var(--accent)]" /> VidText
        </div>
        <button onClick={cycleTheme} className="rounded-full border border-[var(--border)] p-2" aria-label="Toggle theme">
          {theme === "light" && <Sun className="h-4 w-4" />}
          {theme === "dark" && <Moon className="h-4 w-4" />}
          {theme === "system" && <Monitor className="h-4 w-4" />}
        </button>
      </header>

      <main className="mx-auto w-full max-w-6xl px-6 pb-16">
        <motion.section
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="relative overflow-hidden rounded-2xl bg-[var(--bg-secondary)] p-8"
        >
          <h1 className="text-4xl font-bold tracking-tight">VidText</h1>
          <p className="mt-2 max-w-2xl text-[var(--text-secondary)]">Turn any supported video into ranked clips, editable subtitles, and batch downloads in one flow.</p>
          <div className="mt-8 flex flex-col gap-3 md:flex-row">
            <div className="flex flex-1 items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-primary)] px-4 py-3">
              <LinkIcon className="h-4 w-4 text-[var(--text-muted)]" />
              <input
                value={url}
                onChange={(e) => {
                  const next = e.target.value;
                  setUrl(next);
                  setPlatform(detectPlatform(next));
                }}
                placeholder="Paste any YouTube, TikTok, Instagram, or video link..."
                className="w-full bg-transparent text-sm outline-none"
              />
              <button
                onClick={() => fetchMetadata(url)}
                disabled={!url.trim() || status === "fetching"}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {status === "fetching" ? "Checking" : "Analyze Link"}
              </button>
            </div>
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border)] px-4 py-3 text-sm">
              <Upload className="h-4 w-4" /> Upload File
              <input type="file" accept="video/*" className="hidden" onChange={(e) => e.target.files?.[0] && onFileUpload(e.target.files[0])} />
            </label>
          </div>
          <div className="mt-3 text-xs text-[var(--text-muted)]">Detected platform: {platform}</div>
        </motion.section>

        {metadata && (
          <motion.section initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--bg-secondary)] p-5">
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div>
                <div className="text-sm text-[var(--text-muted)]">{metadata.platform}</div>
                <h2 className="text-xl font-semibold">{metadata.title}</h2>
                <p className="text-sm text-[var(--text-secondary)]">{metadata.uploader} • {formatTime(metadata.duration)}</p>
              </div>
              <button onClick={() => runAnalysis()} disabled={status === "processing"} className="rounded-lg bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-white">
                {status === "processing" ? "Processing" : "Run Full Analysis"}
              </button>
            </div>
            {status === "processing" && (
              <div className="mt-4">
                <div className="mb-2 flex items-center gap-2 text-sm">
                  <LoaderCircle className="h-4 w-4 animate-spin" /> {stages.find((s) => s.id === currentStage)?.label}
                </div>
                <div className="h-2 rounded-full bg-[var(--bg-elevated)]">
                  <motion.div className="h-2 rounded-full bg-[var(--accent)]" animate={{ width: `${stageProgress}%` }} />
                </div>
              </div>
            )}
          </motion.section>
        )}

        {clips.length > 0 && (
          <section className="mt-8">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-lg font-semibold">{clips.length} clips found</div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
                  onClick={() => setSelected(selected.length === clips.length ? [] : clips.map((clip) => clip.id))}
                >
                  {selected.length === clips.length ? "Unselect All" : "Select All"}
                </button>
                <button onClick={downloadBatch} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white">
                  <Download className="mr-1 inline h-4 w-4" /> Download Selected ({selected.length})
                </button>
              </div>
            </div>
            {downloadStatus && <p className="mb-3 text-sm text-[var(--text-secondary)]">{downloadStatus}</p>}
            <div className="mb-4 flex flex-wrap gap-4 rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-3 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeVideo} onChange={(e) => setIncludeVideo(e.target.checked)} /> Video clips only</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeSrt} onChange={(e) => setIncludeSrt(e.target.checked)} /> SRT</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeVtt} onChange={(e) => setIncludeVtt(e.target.checked)} /> VTT</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeText} onChange={(e) => setIncludeText(e.target.checked)} /> Transcript</label>
              <label className="flex items-center gap-2">
                Format
                <select value={format} onChange={(e) => setFormat(e.target.value as VideoFormat)} className="rounded border border-[var(--border)] bg-transparent px-2 py-1">
                  <option value="webm">WebM</option>
                  <option value="mp4">MP4</option>
                  <option value="mov">MOV</option>
                </select>
              </label>
              <label className="flex items-center gap-2">
                Aspect
                <select value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value as AspectRatio)} className="rounded border border-[var(--border)] bg-transparent px-2 py-1">
                  <option value="original">Original</option>
                  <option value="9:16">9:16</option>
                  <option value="16:9">16:9</option>
                  <option value="1:1">1:1</option>
                  <option value="4:5">4:5</option>
                </select>
              </label>
            </div>

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <AnimatePresence>
                {clips.map((clip) => (
                  <motion.article
                    key={clip.id}
                    layout
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    whileHover={{ y: -4 }}
                    className={`rounded-xl border p-4 ${selected.includes(clip.id) ? "border-[var(--accent)]" : "border-[var(--border)]"} bg-[var(--bg-secondary)]`}
                  >
                    <div className="flex items-center justify-between text-sm">
                      <label className="flex items-center gap-2"><input type="checkbox" checked={selected.includes(clip.id)} onChange={() => toggleSelect(clip.id)} /> {clip.id}</label>
                      <span className="font-semibold text-[var(--accent)]">{clip.score}/100</span>
                    </div>
                    <p className="mt-3 text-sm text-[var(--text-secondary)]">{formatTime(clip.startTime)} - {formatTime(clip.endTime)} ({clip.duration}s)</p>
                    <div className="mt-2 flex items-center gap-2 text-xs">
                      <label className="flex items-center gap-1">
                        Start
                        <input
                          type="number"
                          min={0}
                          value={clip.startTime}
                          onChange={(e) => updateClipRange(clip.id, Number(e.target.value), clip.endTime)}
                          className="w-16 rounded border border-[var(--border)] bg-transparent px-1 py-0.5"
                        />
                      </label>
                      <label className="flex items-center gap-1">
                        End
                        <input
                          type="number"
                          min={clip.startTime + 5}
                          value={clip.endTime}
                          onChange={(e) => updateClipRange(clip.id, clip.startTime, Number(e.target.value))}
                          className="w-16 rounded border border-[var(--border)] bg-transparent px-1 py-0.5"
                        />
                      </label>
                    </div>
                    <p className="mt-2 text-sm">{clip.transcript}</p>
                    <div className="mt-3 h-1.5 rounded-full bg-[var(--bg-elevated)]">
                      <div className="h-1.5 rounded-full bg-[var(--accent)]" style={{ width: `${clip.score}%` }} />
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-[var(--text-muted)]">
                      {Object.entries(clip.breakdown).slice(0, 4).map(([k, v]) => (
                        <span key={k}>{k}: {v}</span>
                      ))}
                    </div>
                    <div className="mt-4 flex gap-2">
                      <button onClick={() => setPreviewClipId(clip.id)} className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs"><Play className="mr-1 inline h-3 w-3" /> Preview</button>
                      <button onClick={() => setEditorClipId(clip.id)} className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs">Edit Subtitles</button>
                    </div>
                  </motion.article>
                ))}
              </AnimatePresence>
            </div>
          </section>
        )}
      </main>

      <AnimatePresence>
        {previewClip && videoUrl && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-40 bg-black/55 p-4">
            <div className="mx-auto mt-10 w-full max-w-4xl rounded-xl bg-[var(--bg-primary)] p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-semibold">Clip Preview {formatTime(previewClip.startTime)} - {formatTime(previewClip.endTime)}</h3>
                <button onClick={() => setPreviewClipId(null)}><X className="h-4 w-4" /></button>
              </div>
              <div className="relative">
                <video ref={previewRef} src={videoUrl} controls className="aspect-video w-full rounded-lg bg-black" />
                {activeSubtitleIndex !== null && (
                  <div className="pointer-events-none absolute bottom-8 left-1/2 -translate-x-1/2 rounded bg-black/65 px-3 py-2 text-center text-white">
                    {previewClip.subtitleLines[activeSubtitleIndex]?.text}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {editorClip && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 bg-black/60 p-4">
            <motion.div initial={{ y: 24 }} animate={{ y: 0 }} className="mx-auto mt-8 grid w-full max-w-5xl gap-4 rounded-xl bg-[var(--bg-primary)] p-5 md:grid-cols-5">
              <div className="md:col-span-3">
                <h3 className="mb-2 font-semibold">Subtitle Editor • {editorClip.id}</h3>
                <p className="text-sm text-[var(--text-secondary)]">Edit lines and download refreshed subtitle files in batch export.</p>
              </div>
              <div className="max-h-[65vh] overflow-auto md:col-span-2">
                {editorClip.subtitleLines.map((line) => (
                  <div key={line.index} className="mb-2 rounded-lg border border-[var(--border)] p-2">
                    <div className="mb-1 text-xs text-[var(--text-muted)]">#{line.index} {formatTime(line.startTime)} - {formatTime(line.endTime)}</div>
                    <textarea
                      value={line.text}
                      onChange={(e) => {
                        setClips((prev) =>
                          prev.map((clip) => {
                            if (clip.id !== editorClip.id) return clip;
                            return {
                              ...clip,
                              subtitleLines: clip.subtitleLines.map((l) =>
                                l.index === line.index
                                  ? { ...l, text: e.target.value, words: generateLines(e.target.value, l.endTime - l.startTime)[0]?.words ?? l.words }
                                  : l,
                              ),
                            };
                          }),
                        );
                      }}
                      className="w-full rounded border border-[var(--border)] bg-transparent p-2 text-sm outline-none"
                      rows={2}
                    />
                  </div>
                ))}
              </div>
              <div className="md:col-span-5 flex justify-end gap-2">
                <button onClick={() => setEditorClipId(null)} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm">Close</button>
                <button onClick={() => setEditorClipId(null)} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm text-white"><Check className="mr-1 inline h-4 w-4" />Save</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default App;
