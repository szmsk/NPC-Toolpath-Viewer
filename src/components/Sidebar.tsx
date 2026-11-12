/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useEffect, useState } from 'react';
import { Upload, FileCode, Search, Trash2, FolderPlus, Folder, Loader2 } from 'lucide-react';
import { ParsedGCode, MachineSettings } from '../types';
import { parseGCode } from '../utils/gcodeParser';

interface SidebarProps {
  files: ParsedGCode[];
  setFiles: React.Dispatch<React.SetStateAction<ParsedGCode[]>>;
  activeFile: ParsedGCode | null;
  setActiveFile: (file: ParsedGCode | null) => void;
  settings: MachineSettings;
  loadSampleFiles: () => void;
}

interface FileWithPath {
  file: File;
  relativePath?: string;
}

const IGNORED_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'ico', 'svg',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'zip', 'rar', '7z', 'tar', 'gz',
  'exe', 'dll', 'bin', 'dmg',
  'mp3', 'mp4', 'wav', 'avi', 'mkv',
  'stl', 'step', 'stp', 'obj', '3ds',
  'db', 'ini', 'ds_store'
]);

function isLikelyGCodeOrTextFile(filename: string): boolean {
  if (filename.startsWith('.') || filename.startsWith('Thumbs.db') || filename.toLowerCase() === 'desktop.ini') {
    return false;
  }
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  if (IGNORED_EXTENSIONS.has(ext)) {
    return false;
  }
  return true;
}

// Recursively traverse dropped files and directories at any depth
async function extractFilesFromDataTransfer(
  items: DataTransferItemList | null,
  fallbackFiles: FileList | null
): Promise<FileWithPath[]> {
  const result: FileWithPath[] = [];

  if (items && items.length > 0 && typeof (items[0] as unknown as { webkitGetAsEntry?: unknown }).webkitGetAsEntry === 'function') {
    const entries: { entry: any; currentPath: string }[] = [];
    for (let i = 0; i < items.length; i++) {
      const entry = (items[i] as any).webkitGetAsEntry();
      if (entry) {
        entries.push({ entry, currentPath: '' });
      }
    }

    async function processEntry(entry: any, currentPath: string): Promise<void> {
      if (!entry) return;

      if (entry.isFile) {
        await new Promise<void>((resolve) => {
          entry.file(
            (file: File) => {
              const fullRel = currentPath ? `${currentPath}/${file.name}` : (file.webkitRelativePath || file.name);
              result.push({ file, relativePath: fullRel });
              resolve();
            },
            () => resolve()
          );
        });
      } else if (entry.isDirectory) {
        const dirReader = entry.createReader();
        const dirName = entry.name;
        const nextPath = currentPath ? `${currentPath}/${dirName}` : dirName;

        const readBatch = async (): Promise<void> => {
          const batch: any[] = await new Promise((resolve) => {
            dirReader.readEntries(
              (entriesList: any[]) => resolve(entriesList || []),
              () => resolve([])
            );
          });

          if (batch && batch.length > 0) {
            for (const child of batch) {
              await processEntry(child, nextPath);
            }
            // Continue reading in case directory has >100 entries
            await readBatch();
          }
        };

        await readBatch();
      }
    }

    for (const item of entries) {
      await processEntry(item.entry, '');
    }

    return result;
  }

  if (fallbackFiles) {
    for (let i = 0; i < fallbackFiles.length; i++) {
      const f = fallbackFiles[i];
      result.push({
        file: f,
        relativePath: f.webkitRelativePath || f.name,
      });
    }
  }

  return result;
}

/**
 * Micro-component that renders a tiny, highly efficient preview
 * of the toolpath directly in the file list items.
 */
function MiniThumbnail({ file }: { file: ParsedGCode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = 44 * dpr;
    canvas.height = 44 * dpr;
    ctx.scale(dpr, dpr);

    // Dark background for contrast
    ctx.fillStyle = '#0f172a'; // slate-900
    ctx.fillRect(0, 0, 44, 44);

    const bbox = file.boundingBox;
    const size = bbox.size;
    const maxDim = Math.max(size.x, size.y, 1);
    
    // Pad to fit 44x44
    const padding = 4;
    const scale = (44 - padding * 2) / maxDim;

    // Offsets to center
    const offsetX = padding - bbox.min.x * scale + (maxDim - size.x) * scale / 2;
    const offsetY = padding - bbox.min.y * scale + (maxDim - size.y) * scale / 2;

    // Draw first 150 cut segments to keep it lightweight and blazing fast
    const cuts = file.segments.filter(s => s.type === 'cut').slice(0, 150);

    ctx.lineWidth = 1.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (cuts.length > 0) {
      ctx.strokeStyle = '#6366f1'; // Indigo for cut
      ctx.beginPath();
      ctx.moveTo(
        cuts[0].start.x * scale + offsetX,
        44 - (cuts[0].start.y * scale + offsetY) // Flip Y
      );
      for (let i = 0; i < cuts.length; i++) {
        ctx.lineTo(
          cuts[i].end.x * scale + offsetX,
          44 - (cuts[i].end.y * scale + offsetY)
        );
      }
      ctx.stroke();
    } else if (file.segments.length > 0) {
      // Draw G0 if no cuts exist
      const travels = file.segments.slice(0, 100);
      ctx.strokeStyle = '#f43f5e'; // Rose for travel
      ctx.beginPath();
      ctx.moveTo(
        travels[0].start.x * scale + offsetX,
        44 - (travels[0].start.y * scale + offsetY)
      );
      for (let i = 0; i < travels.length; i++) {
        ctx.lineTo(
          travels[i].end.x * scale + offsetX,
          44 - (travels[i].end.y * scale + offsetY)
        );
      }
      ctx.stroke();
    } else {
      // Empty file cross symbol
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(12, 12); ctx.lineTo(32, 32);
      ctx.moveTo(32, 12); ctx.lineTo(12, 32);
      ctx.stroke();
    }
  }, [file]);

  return (
    <canvas 
      ref={canvasRef} 
      className="w-11 h-11 shrink-0 rounded border border-slate-800 bg-slate-900 pointer-events-none" 
      style={{ width: '44px', height: '44px' }}
    />
  );
}

export default function Sidebar({
  files,
  setFiles,
  activeFile,
  setActiveFile,
  settings,
}: SidebarProps) {
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadingCount, setLoadingCount] = useState<number>(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const directoryInputRef = useRef<HTMLInputElement>(null);

  // File parsing engine for files & directories
  const handleLoadFilesFromList = async (filesWithPaths: FileWithPath[]) => {
    if (!filesWithPaths || filesWithPaths.length === 0) return;

    // Filter out obvious system and binary files
    const validFiles = filesWithPaths.filter(({ file }) => isLikelyGCodeOrTextFile(file.name));
    if (validFiles.length === 0) return;

    setIsLoading(true);
    setLoadingCount(validFiles.length);

    try {
      const newFilesPromises = validFiles.map(({ file, relativePath }) => {
        return new Promise<ParsedGCode>((resolve) => {
          const reader = new FileReader();
          reader.onload = (e) => {
            const text = (e.target?.result as string) || '';
            const parsed = parseGCode(file.name, text, file.size, settings, relativePath);
            resolve(parsed);
          };
          reader.onerror = () => {
            const parsed = parseGCode(file.name, '', file.size, settings, relativePath);
            resolve(parsed);
          };
          reader.readAsText(file);
        });
      });

      const parsedFiles = await Promise.all(newFilesPromises);

      setFiles((prev) => {
        // Exclude duplicates based on relative path or filename
        const existingKeys = new Set(prev.map(f => f.relativePath || f.filename));
        const filteredNew = parsedFiles.filter(f => !existingKeys.has(f.relativePath || f.filename));
        const updated = [...prev, ...filteredNew];
        
        // Auto select the first newly added file
        if (filteredNew.length > 0 && !activeFile) {
          setActiveFile(filteredNew[0]);
        } else if (filteredNew.length > 0 && prev.length === 0) {
          setActiveFile(filteredNew[0]);
        }
        return updated;
      });
    } finally {
      setIsLoading(false);
      setLoadingCount(0);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const list: FileWithPath[] = [];
      for (let i = 0; i < e.target.files.length; i++) {
        const file = e.target.files[i];
        list.push({
          file,
          relativePath: file.webkitRelativePath || file.name,
        });
      }
      handleLoadFilesFromList(list);
    }
    e.target.value = '';
  };

  const handleDirectoryInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const list: FileWithPath[] = [];
      for (let i = 0; i < e.target.files.length; i++) {
        const file = e.target.files[i];
        list.push({
          file,
          relativePath: file.webkitRelativePath || file.name,
        });
      }
      handleLoadFilesFromList(list);
    }
    e.target.value = '';
  };

  // Drag & drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const extracted = await extractFilesFromDataTransfer(e.dataTransfer.items, e.dataTransfer.files);
    if (extracted.length > 0) {
      handleLoadFilesFromList(extracted);
    }
  };

  // Delete a single file
  const handleDeleteFile = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFiles((prev) => {
      const filtered = prev.filter(f => f.id !== id);
      if (activeFile?.id === id) {
        setActiveFile(filtered.length > 0 ? filtered[0] : null);
      }
      return filtered;
    });
  };

  // Clear list entirely without blocking confirmation dialogs
  const handleClearAll = () => {
    setFiles([]);
    setActiveFile(null);
  };

  // Format bytes to readable size
  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  const filteredFiles = files.filter(f => {
    const search = searchTerm.toLowerCase();
    const matchesName = f.filename.toLowerCase().includes(search);
    const matchesPath = f.relativePath ? f.relativePath.toLowerCase().includes(search) : false;
    return matchesName || matchesPath;
  });

  // Global & scoped keyboard navigation for switching files with ArrowUp / ArrowDown
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;

      const target = e.target as HTMLElement | null;
      // Do not intercept if user is typing in generic form fields or modals, but allow search input
      const isOtherInput = target && (
        target.tagName === 'TEXTAREA' || 
        (target.tagName === 'INPUT' && target !== document.querySelector('#sidebar-search-input'))
      );
      if (isOtherInput) return;

      if (filteredFiles.length === 0) return;

      e.preventDefault();
      const currentIndex = filteredFiles.findIndex(f => f.id === activeFile?.id);

      if (e.key === 'ArrowDown') {
        let nextIndex = 0;
        if (currentIndex === -1) {
          nextIndex = 0;
        } else {
          nextIndex = (currentIndex + 1) % filteredFiles.length;
        }
        setActiveFile(filteredFiles[nextIndex]);
      } else if (e.key === 'ArrowUp') {
        let prevIndex = 0;
        if (currentIndex === -1) {
          prevIndex = filteredFiles.length - 1;
        } else {
          prevIndex = (currentIndex - 1 + filteredFiles.length) % filteredFiles.length;
        }
        setActiveFile(filteredFiles[prevIndex]);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [filteredFiles, activeFile, setActiveFile]);

  // Auto-scroll active file item into view
  useEffect(() => {
    if (activeFile) {
      const el = document.getElementById(`file-item-${activeFile.id}`);
      if (el) {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }, [activeFile?.id]);

  return (
    <div className="flex flex-col h-full bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl" id="sidebar-files">
      
      {/* Search and Header Section */}
      <div className="p-4 bg-slate-950 border-b border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileCode className="w-5 h-5 text-indigo-400" />
            <h2 className="text-sm font-bold text-slate-200">Katalog plików NCP</h2>
          </div>
          <div className="flex items-center gap-1.5">
            {files.length > 0 && (
              <button
                onClick={handleClearAll}
                className="text-[11px] text-rose-400 hover:text-rose-300 hover:bg-rose-950/40 border border-rose-900/30 px-2 py-0.5 rounded transition-all cursor-pointer flex items-center gap-1"
                title="Wyczyść całą listę plików"
              >
                <Trash2 className="w-3 h-3" />
                <span className="hidden xs:inline">Wyczyść</span>
              </button>
            )}
            <span className="hidden sm:inline-flex items-center gap-0.5 text-[10px] bg-slate-800/80 text-slate-400 font-mono px-1.5 py-0.5 rounded border border-slate-700/50" title="Przełączaj pliki strzałkami na klawiaturze">
              <kbd>↑</kbd><kbd>↓</kbd>
            </span>
            <span className="text-xs bg-slate-800 text-slate-300 font-mono font-semibold px-2 py-0.5 rounded-full">
              {files.length} {files.length === 1 ? 'plik' : files.length >= 2 && files.length <= 4 ? 'pliki' : 'plików'}
            </span>
          </div>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-slate-500" />
          <input
            id="sidebar-search-input"
            type="text"
            placeholder="Szukaj pliku lub folderu... (↑/↓ nawigacja)"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full text-xs pl-9 pr-3 py-2 bg-slate-900 border border-slate-800 rounded-lg text-slate-300 placeholder-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
          />
        </div>

        {isLoading && (
          <div className="flex items-center gap-2 px-2.5 py-1.5 bg-indigo-950/60 border border-indigo-900/50 rounded-lg text-[11px] text-indigo-300 font-medium animate-pulse">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
            <span>Wczytywanie i parsowanie {loadingCount} plików...</span>
          </div>
        )}
      </div>

      {/* Files List View */}
      <div className="flex-1 overflow-y-auto max-h-[280px] lg:max-h-none p-3 space-y-2">
        {filteredFiles.length > 0 ? (
          filteredFiles.map((file) => {
            const isActive = activeFile?.id === file.id;
            const subDirPath = file.relativePath && file.relativePath.includes('/')
              ? file.relativePath.substring(0, file.relativePath.lastIndexOf('/'))
              : null;
            
            return (
              <div
                key={file.id}
                id={`file-item-${file.id}`}
                onClick={() => setActiveFile(file)}
                className={`group flex items-center gap-3 p-2.5 rounded-lg border cursor-pointer select-none transition-all ${
                  isActive
                    ? 'bg-indigo-600/10 border-indigo-500/80 shadow-md ring-1 ring-indigo-500/30'
                    : 'bg-slate-950/40 border-slate-800 hover:bg-slate-800/40 hover:border-slate-700'
                }`}
              >
                {/* Visual Thumbnail */}
                <MiniThumbnail file={file} />

                {/* Info Text */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className={`text-xs font-semibold truncate ${
                        isActive ? 'text-indigo-300' : 'text-slate-200 group-hover:text-white'
                      }`}
                      title={file.relativePath || file.filename}
                    >
                      {file.filename}
                    </span>
                    {file.isExample && (
                      <span className="text-[8px] bg-indigo-950 text-indigo-400 font-bold border border-indigo-900/40 px-1 py-0.5 rounded uppercase shrink-0">
                        Wzór
                      </span>
                    )}
                  </div>

                  {/* Subfolder path badge */}
                  {subDirPath && (
                    <div 
                      className="flex items-center gap-1 text-[10px] text-indigo-400/90 font-mono truncate mt-0.5"
                      title={`Ścieżka: ${file.relativePath}`}
                    >
                      <Folder className="w-2.5 h-2.5 shrink-0 text-indigo-400" />
                      <span className="truncate">{subDirPath}</span>
                    </div>
                  )}

                  {/* Dimensions & Hole badge */}
                  {file.cutBoundingBox && file.cutBoundingBox.size.x > 0 && file.cutBoundingBox.size.y > 0 && (
                    <div className="flex items-center gap-1.5 text-[10px] text-sky-400 font-mono mt-0.5">
                      <span className="font-bold">
                        {Math.abs(file.cutBoundingBox.size.x - Math.round(file.cutBoundingBox.size.x)) < 0.005 ? Math.round(file.cutBoundingBox.size.x) : file.cutBoundingBox.size.x.toFixed(1)}
                        ×
                        {Math.abs(file.cutBoundingBox.size.y - Math.round(file.cutBoundingBox.size.y)) < 0.005 ? Math.round(file.cutBoundingBox.size.y) : file.cutBoundingBox.size.y.toFixed(1)} mm
                      </span>
                      {file.holes && file.holes.length > 0 && file.holes[0].diameter > 0 && (
                        <span className="text-amber-400 font-semibold">
                          • Ø {Math.abs(file.holes[0].diameter - Math.round(file.holes[0].diameter)) < 0.005 ? Math.round(file.holes[0].diameter) : file.holes[0].diameter.toFixed(1)} mm
                        </span>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between text-[10px] text-slate-400 mt-1 font-mono">
                    <span>{formatBytes(file.filesize)}</span>
                    <span className="text-slate-500">
                      {file.segments.length} komend
                    </span>
                  </div>
                </div>

                {/* Actions */}
                <button
                  onClick={(e) => handleDeleteFile(file.id, e)}
                  className="opacity-0 group-hover:opacity-100 p-1.5 rounded text-slate-500 hover:text-rose-400 hover:bg-slate-800/50 transition-all shrink-0 cursor-pointer"
                  title="Usuń plik"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        ) : (
          <div className="flex flex-col items-center justify-center py-12 px-4 text-center text-slate-500 space-y-3">
            <FileCode className="w-8 h-8 text-slate-700 animate-pulse" />
            <div className="text-xs">
              {searchTerm ? 'Brak plików spełniających kryteria wyszukiwania' : 'Brak wczytanych plików NCP'}
            </div>
            {!searchTerm && (
              <div className="flex flex-col sm:flex-row items-center gap-2 mt-1">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs font-semibold text-indigo-400 hover:text-indigo-300 flex items-center gap-1.5 transition-all cursor-pointer bg-indigo-950/40 px-3 py-1.5 rounded-lg border border-indigo-900/50 hover:bg-indigo-950"
                >
                  <Upload className="w-3.5 h-3.5" /> Wczytaj pliki
                </button>
                <button
                  onClick={() => directoryInputRef.current?.click()}
                  className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 flex items-center gap-1.5 transition-all cursor-pointer bg-emerald-950/40 px-3 py-1.5 rounded-lg border border-emerald-900/50 hover:bg-emerald-950"
                >
                  <FolderPlus className="w-3.5 h-3.5" /> Wybierz folder
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Drag & Drop Upload Hub */}
      <div className="p-3 bg-slate-950 border-t border-slate-800 space-y-2">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".ncp,.nc,.gcode,.tap,.cnc,.txt"
          onChange={handleFileInputChange}
          className="hidden"
        />

        {/* Directory input for selecting whole folders and subfolders recursively */}
        <input
          ref={directoryInputRef}
          type="file"
          {...{
            webkitdirectory: "",
            directory: "",
            multiple: true
          }}
          onChange={handleDirectoryInputChange}
          className="hidden"
        />

        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => directoryInputRef.current?.click()}
          className={`border-2 border-dashed rounded-lg p-2.5 text-center cursor-pointer select-none transition-all duration-200 ${
            isDragOver
              ? 'border-indigo-500 bg-indigo-500/10 text-indigo-300 scale-[0.98]'
              : 'border-slate-800 hover:border-slate-700 bg-slate-900/60 hover:bg-slate-900 text-slate-400 hover:text-slate-300'
          }`}
        >
          <Upload className={`w-5 h-5 mx-auto mb-1 text-indigo-400/80 ${isDragOver ? 'animate-bounce' : ''}`} />
          <p className="text-[11px] font-semibold text-slate-200">Przeciągnij i upuść pliki lub cały folder</p>
          <p className="text-[9px] text-slate-400 mt-0.5">Automatyczne wczytywanie wszystkich podfolderów</p>
          <p className="text-[8px] text-slate-500 mt-0.5">Obsługuje: .NCP, .NC, .GCODE, .TAP, .CNC, .TXT</p>
        </div>

        {/* Manual selection buttons */}
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center justify-center gap-1.5 py-2 px-3 text-[11px] font-semibold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-800 hover:border-slate-700 rounded-lg transition-all cursor-pointer"
            title="Wybierz pojedyncze pliki lub zaznacz wiele"
          >
            <Upload className="w-3.5 h-3.5 text-indigo-400" />
            Wybierz pliki
          </button>
          <button
            onClick={() => directoryInputRef.current?.click()}
            className="flex items-center justify-center gap-1.5 py-2 px-3 text-[11px] font-semibold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-800 hover:border-slate-700 rounded-lg transition-all cursor-pointer"
            title="Wybierz cały folder z podfolderami"
          >
            <FolderPlus className="w-3.5 h-3.5 text-emerald-400" />
            Wybierz folder
          </button>
        </div>

        {/* Clear all lists */}
        {files.length > 0 && (
          <button
            onClick={handleClearAll}
            className="w-full py-1.5 text-center text-xs text-rose-400 hover:text-rose-300 hover:bg-rose-950/20 rounded-md transition-all border border-rose-900/20 cursor-pointer"
          >
            Wyczyść listę plików
          </button>
        )}
      </div>
    </div>
  );
}
