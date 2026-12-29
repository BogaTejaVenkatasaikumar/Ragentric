import React, { useEffect, useRef, useState } from 'react';
import { Upload, Trash2, AlertCircle } from 'lucide-react';

export interface ImageUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentValue?: string | null;
  onSelect: (value: string) => void | Promise<void>;
  onRemove?: () => void | Promise<void>;
  title?: string;
  recommendedDimensions?: string;
  maxFileSizeMb?: number;
  allowSvg?: boolean;
  /** Maximum width when optimizing uploaded raster images on canvas. */
  maxWidth?: number;
  /** Maximum height when optimizing uploaded raster images on canvas. */
  maxHeight?: number;
  /** Output MIME type for canvas optimization ('image/jpeg' for cover photos, 'image/png' for logos). */
  outputFormat?: 'image/png' | 'image/jpeg';
  /** Maximum allowed data URL string length after optimization. */
  maxDataUrlLength?: number;
  jpegQuality?: number;
  isBusy?: boolean;
}

function isValidWebImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export const ImageUploadModal: React.FC<ImageUploadModalProps> = ({
  isOpen,
  onClose,
  currentValue,
  onSelect,
  onRemove,
  title = 'Upload image',
  recommendedDimensions = '200×200 pixels',
  maxFileSizeMb = 5,
  allowSvg = true,
  maxWidth = 256,
  maxHeight = 256,
  outputFormat = 'image/png',
  maxDataUrlLength = 512_000,
  jpegQuality = 0.84,
  isBusy = false,
}) => {
  const [tab, setTab] = useState<'upload' | 'link'>('upload');
  const [linkValue, setLinkValue] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!isOpen) return;
    setTab('upload');
    setErrorMsg(null);
    setIsDragging(false);
    setIsProcessing(false);
    dragDepthRef.current = 0;
    const initialLink =
      currentValue && /^https?:\/\//i.test(currentValue.trim()) ? currentValue.trim() : '';
    setLinkValue(initialLink);
  }, [isOpen, currentValue]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy && !isProcessing) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, isBusy, isProcessing, onClose]);

  useEffect(() => {
    if (isOpen && tab === 'link') {
      const id = window.setTimeout(() => linkInputRef.current?.focus(), 30);
      return () => window.clearTimeout(id);
    }
  }, [isOpen, tab]);

  if (!isOpen) return null;

  const busy = isBusy || isProcessing;
  const acceptedMimeTypes = allowSvg
    ? 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml'
    : 'image/png,image/jpeg,image/webp,image/gif';

  const processFile = (file: File) => {
    setErrorMsg(null);
    const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
    const isRaster =
      file.type === 'image/png' ||
      file.type === 'image/jpeg' ||
      file.type === 'image/jpg' ||
      file.type === 'image/webp' ||
      file.type === 'image/gif';

    if (!isRaster && !(allowSvg && isSvg)) {
      setErrorMsg(
        allowSvg
          ? 'Please choose a PNG, JPG, WebP, GIF, or SVG image.'
          : 'Please choose a PNG, JPG, WebP, or GIF image.'
      );
      return;
    }

    if (file.size > maxFileSizeMb * 1024 * 1024) {
      setErrorMsg(`Image exceeds the ${maxFileSizeMb} MB size limit.`);
      return;
    }

    setIsProcessing(true);

    if (isSvg) {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const result = typeof reader.result === 'string' ? reader.result : '';
          if (!result || result.length > maxDataUrlLength) {
            setErrorMsg('SVG file is too large. Please use a smaller SVG or PNG.');
            return;
          }
          await onSelect(result);
          onClose();
        } catch (err: any) {
          setErrorMsg(err?.message || 'Could not apply this image.');
        } finally {
          setIsProcessing(false);
        }
      };
      reader.onerror = () => {
        setErrorMsg('Could not read the selected file.');
        setIsProcessing(false);
      };
      reader.readAsDataURL(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = async () => {
        try {
          let width = img.width;
          let height = img.height;
          if (width > maxWidth || height > maxHeight) {
            const ratio = Math.min(maxWidth / width, maxHeight / height);
            width = Math.max(1, Math.round(width * ratio));
            height = Math.max(1, Math.round(height * ratio));
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          let dataUrl = '';

          if (ctx) {
            if (outputFormat === 'image/jpeg') {
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, width, height);
            }
            ctx.drawImage(img, 0, 0, width, height);
            dataUrl =
              outputFormat === 'image/jpeg'
                ? canvas.toDataURL('image/jpeg', jpegQuality)
                : canvas.toDataURL('image/png');

            // If still over the limit (e.g. dense cover image), re-encode JPEG with gentler quality
            if (dataUrl.length > maxDataUrlLength && outputFormat === 'image/jpeg') {
              for (const q of [0.72, 0.58, 0.45]) {
                const candidate = canvas.toDataURL('image/jpeg', q);
                dataUrl = candidate;
                if (candidate.length <= maxDataUrlLength) break;
              }
            }
            if (dataUrl.length > maxDataUrlLength && outputFormat === 'image/png') {
              dataUrl = canvas.toDataURL('image/webp', 0.85);
            }
          } else if (typeof reader.result === 'string') {
            dataUrl = reader.result;
          }

          if (!dataUrl || dataUrl.length > maxDataUrlLength) {
            setErrorMsg('Optimized image is still too large. Please upload a smaller image or paste a link.');
            return;
          }
          await onSelect(dataUrl);
          onClose();
        } catch (err: any) {
          setErrorMsg(err?.message || 'Could not process the image.');
        } finally {
          setIsProcessing(false);
        }
      };
      img.onerror = () => {
        setErrorMsg('Could not decode this image file. Please try another image.');
        setIsProcessing(false);
      };
      if (typeof reader.result === 'string') {
        img.src = reader.result;
      } else {
        setErrorMsg('Could not read the selected file.');
        setIsProcessing(false);
      }
    };
    reader.onerror = () => {
      setErrorMsg('Could not read the selected file.');
      setIsProcessing(false);
    };
    reader.readAsDataURL(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) processFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (busy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) processFile(file);
  };

  const handleLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const cleaned = linkValue.trim();
    if (!isValidWebImageUrl(cleaned)) {
      setErrorMsg('Please enter a valid http:// or https:// image link.');
      return;
    }
    setIsProcessing(true);
    try {
      await onSelect(cleaned);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not save this image link.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRemoveClick = async () => {
    if (!onRemove || busy) return;
    setErrorMsg(null);
    setIsProcessing(true);
    try {
      await onRemove();
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not remove this image.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#15112B]/35 backdrop-blur-[2px]"
      onClick={() => {
        if (!busy) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="w-full max-w-[540px] rounded-2xl bg-white border border-[#E3E4EA] shadow-[0_24px_64px_rgba(21,17,43,0.18)] overflow-hidden font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Tab Header (Tally-inspired: Upload | Link ... Remove) */}
        <div className="px-5 pt-3 border-b border-[#E3E4EA] flex items-center justify-between gap-4">
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => {
                setTab('upload');
                setErrorMsg(null);
              }}
              className={`pb-3 text-sm font-semibold border-b-2 transition cursor-pointer ${
                tab === 'upload'
                  ? 'border-[#15112B] text-[#15112B]'
                  : 'border-transparent text-[#8A879D] hover:text-[#15112B]'
              }`}
            >
              Upload
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('link');
                setErrorMsg(null);
              }}
              className={`pb-3 text-sm font-semibold border-b-2 transition cursor-pointer ${
                tab === 'link'
                  ? 'border-[#15112B] text-[#15112B]'
                  : 'border-transparent text-[#8A879D] hover:text-[#15112B]'
              }`}
            >
              Link
            </button>
          </div>

          <div className="pb-2.5 flex items-center gap-2">
            {onRemove && currentValue && (
              <button
                type="button"
                onClick={handleRemoveClick}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-[#5B586F] hover:text-red-600 hover:bg-red-50 transition cursor-pointer disabled:opacity-45"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-3">
          {errorMsg && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-medium flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {tab === 'upload' ? (
            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                if (!busy) fileInputRef.current?.click();
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !busy) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragEnter={(e) => {
                e.preventDefault();
                e.stopPropagation();
                dragDepthRef.current += 1;
                setIsDragging(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
                if (dragDepthRef.current === 0) setIsDragging(false);
              }}
              onDrop={handleDrop}
              className={`min-h-[240px] rounded-xl border border-dashed flex flex-col items-center justify-center text-center px-6 py-10 transition cursor-pointer select-none ${
                isDragging
                  ? 'border-[#15112B] bg-[#F5F5F8]'
                  : 'border-[#D0D1DC] hover:border-[#8A879D] hover:bg-[#FAFAFC]'
              } ${busy ? 'opacity-60 pointer-events-none' : ''}`}
            >
              <Upload className="w-9 h-9 text-[#5B586F] mb-4 stroke-[1.75]" />
              <p className="text-sm font-semibold text-[#15112B]">
                {busy ? 'Optimizing & saving image...' : 'Click to choose a file or drag here'}
              </p>
              <p className="text-xs text-[#8A879D] mt-2">
                Recommended dimensions: {recommendedDimensions}
              </p>
              <p className="text-xs text-[#8A879D] mt-1">
                Size limit: {maxFileSizeMb} MB
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept={acceptedMimeTypes}
                onChange={handleFileChange}
                className="hidden"
              />
            </div>
          ) : (
            <form onSubmit={handleLinkSubmit} className="space-y-3 py-1">
              <input
                ref={linkInputRef}
                type="url"
                value={linkValue}
                onChange={(e) => {
                  setLinkValue(e.target.value);
                  setErrorMsg(null);
                }}
                placeholder="Paste any image link from the web"
                className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-[#CBD5E1] bg-white text-[#15112B] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#3B82F6]/35 focus:border-[#3B82F6] transition"
              />
              <button
                type="submit"
                disabled={busy || !linkValue.trim()}
                className="w-full py-2.5 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] text-white text-sm font-semibold transition cursor-pointer disabled:opacity-45"
              >
                {busy ? 'Saving...' : 'Submit'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
