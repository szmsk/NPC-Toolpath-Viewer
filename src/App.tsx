/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
  HelpCircle, 
  Cpu, 
  HardDriveDownload,
  Ruler,
  Upload
} from 'lucide-react';
import { ParsedGCode, MachineSettings } from './types';
import Sidebar from './components/Sidebar';
import ToolpathCanvas from './components/ToolpathCanvas';
import { generateExampleFiles } from './utils/gcodeParser';
import { generateOfflineHtml } from './utils/offlineExporter';
import { extractFilesFromDataTransfer, readAndParseFiles } from './utils/fileLoader';

const DEFAULT_SETTINGS: MachineSettings = {
  g0Speed: 3000,
  g1Speed: 1200,
  zSpeed: 400
};

export default function App() {
  const [settings] = useState<MachineSettings>(DEFAULT_SETTINGS);
  const [files, setFiles] = useState<ParsedGCode[]>([]);
  const [activeFile, setActiveFile] = useState<ParsedGCode | null>(null);
  const [activeSegmentIndex, setActiveSegmentIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [showHelpModal, setShowHelpModal] = useState<boolean>(false);
  const [showDimensions, setShowDimensions] = useState<boolean>(true); // on-canvas dimensions toggle
  const [isWindowDragOver, setIsWindowDragOver] = useState<boolean>(false);
  const dragCounterRef = useRef<number>(0);

  const mergeAndOpenFiles = useCallback((parsedFiles: ParsedGCode[]) => {
    if (!parsedFiles || parsedFiles.length === 0) return;

    setFiles((prev) => {
      const updated = [...prev];
      for (const incoming of parsedFiles) {
        const key = incoming.relativePath || incoming.filename;
        const existingIndex = updated.findIndex(
          (f) => (f.relativePath || f.filename) === key
        );
        if (existingIndex !== -1) {
          updated[existingIndex] = incoming;
        } else {
          updated.push(incoming);
        }
      }
      return updated;
    });

    // Always open the first newly dropped/loaded file immediately for reading
    setActiveFile(parsedFiles[0]);
  }, []);

  // Global window drag & drop support so dropping a file from any folder anywhere in the app works
  useEffect(() => {
    const hasFiles = (e: DragEvent) => {
      if (!e.dataTransfer) return false;
      return Array.from(e.dataTransfer.types || []).includes('Files');
    };

    const handleWindowDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragCounterRef.current += 1;
      setIsWindowDragOver(true);
    };

    const handleWindowDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const handleWindowDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
      if (dragCounterRef.current === 0) {
        setIsWindowDragOver(false);
      }
    };

    const handleWindowDrop = async (e: DragEvent) => {
      e.preventDefault();
      dragCounterRef.current = 0;
      setIsWindowDragOver(false);

      const extracted = await extractFilesFromDataTransfer(e.dataTransfer);
      if (extracted.length > 0) {
        const parsed = await readAndParseFiles(extracted, settings);
        mergeAndOpenFiles(parsed);
      }
    };

    window.addEventListener('dragenter', handleWindowDragEnter);
    window.addEventListener('dragover', handleWindowDragOver);
    window.addEventListener('dragleave', handleWindowDragLeave);
    window.addEventListener('drop', handleWindowDrop);

    return () => {
      window.removeEventListener('dragenter', handleWindowDragEnter);
      window.removeEventListener('dragover', handleWindowDragOver);
      window.removeEventListener('dragleave', handleWindowDragLeave);
      window.removeEventListener('drop', handleWindowDrop);
    };
  }, [settings, mergeAndOpenFiles]);

  const loadSampleFiles = () => {
    const examples = generateExampleFiles(settings);
    setFiles(examples);
    if (examples.length > 0) {
      setActiveFile(examples[0]);
    }
  };

  const handleDownloadOfflineApp = () => {
    const htmlString = generateOfflineHtml(files, settings);
    const blob = new Blob([htmlString], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Wizualizator_NCP_Offline.html';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="lg:h-screen lg:max-h-screen lg:overflow-hidden min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans antialiased selection:bg-indigo-600 selection:text-white relative" id="main-application">
      {/* Global Drag & Drop Overlay */}
      {isWindowDragOver && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-6 pointer-events-none">
          <div className="border-2 border-dashed border-indigo-400 bg-indigo-950/50 rounded-2xl px-10 py-12 text-center shadow-2xl max-w-md w-full space-y-3">
            <div className="w-14 h-14 mx-auto rounded-full bg-indigo-600/30 border border-indigo-400/50 flex items-center justify-center">
              <Upload className="w-7 h-7 text-indigo-300 animate-bounce" />
            </div>
            <h3 className="text-lg font-bold text-white">Upuść plik lub folder tutaj</h3>
            <p className="text-xs text-indigo-200/90">
              Pliki .NCP, .NC, .GCODE, .TAP, .CNC lub .TXT zostaną automatycznie wczytane i otwarte do podglądu.
            </p>
          </div>
        </div>
      )}

      {/* 1. APP HEADER */}
      <header className="bg-slate-900 border-b border-slate-800 shrink-0 px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-indigo-600 rounded-lg shadow-lg text-white">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-md font-bold tracking-tight text-white flex items-center gap-2">
              NCP CNC Toolpath Viewer
              <span className="text-[10px] bg-indigo-950 text-indigo-400 font-bold border border-indigo-900 px-2 py-0.5 rounded-full uppercase">
                v1.2.0
              </span>
            </h1>
            <p className="text-xs text-slate-400">Interaktywny podgląd 2D i symulator ścieżki narzędzia dla plików CNC (.ncp / .gcode)</p>
          </div>
        </div>

        {/* Header Actions */}
        <div className="flex items-center gap-2.5">
          {/* Quick Dimensions button in header */}
          <button
            onClick={() => setShowDimensions(!showDimensions)}
            disabled={!activeFile}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-all text-xs cursor-pointer shadow-md disabled:opacity-40 ${
              showDimensions 
                ? 'bg-indigo-600 hover:bg-indigo-500 text-white ring-2 ring-indigo-400/40' 
                : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
            }`}
            title="Włącz lub wyłącz linie wymiarowe bezpośrednio na rysunku detalu"
          >
            <Ruler className="w-4 h-4 text-white" />
            Wymiary {showDimensions ? '(Włączone)' : '(Wyłączone)'}
          </button>

          <button
            onClick={handleDownloadOfflineApp}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-950/80 hover:bg-emerald-900/30 text-emerald-400 hover:text-emerald-300 border border-emerald-900/60 transition-all text-xs cursor-pointer"
            title="Pobierz całą aplikację jako jeden samodzielny plik HTML wraz ze wszystkimi obecnie wczytanymi plikami NCP"
          >
            <HardDriveDownload className="w-4 h-4 text-emerald-400" />
            Pobierz wersję offline (.html)
          </button>

          <button
            onClick={() => setShowHelpModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 transition-all text-xs cursor-pointer"
          >
            <HelpCircle className="w-4 h-4 text-indigo-400" />
            Jak to działa?
          </button>
        </div>
      </header>

      {/* 2. MAIN LAYOUT WORKSPACE */}
      <div className="flex-1 flex flex-col lg:flex-row p-3 gap-3 min-h-0 overflow-hidden">
        
        {/* Left Side: Sidebar with upload/files list */}
        <aside className="w-full lg:w-80 xl:w-96 flex flex-col shrink-0 min-h-0">
          <Sidebar
            files={files}
            setFiles={setFiles}
            activeFile={activeFile}
            setActiveFile={setActiveFile}
            settings={settings}
            loadSampleFiles={loadSampleFiles}
            onFilesLoaded={mergeAndOpenFiles}
          />
        </aside>

        {/* Center/Right Workspace - Pure 2D Visualization Canvas */}
        <main className="flex-1 flex flex-col min-h-0 overflow-hidden bg-slate-900/40 rounded-xl border border-slate-800/80">
          <div className="flex-1 min-h-0">
            <ToolpathCanvas
              parsedFile={activeFile}
              activeSegmentIndex={activeSegmentIndex}
              setActiveSegmentIndex={setActiveSegmentIndex}
              isPlaying={isPlaying}
              setIsPlaying={setIsPlaying}
              showDimensions={showDimensions}
              setShowDimensions={setShowDimensions}
            />
          </div>
        </main>
      </div>

      {/* 3. APP FOOTER */}
      <footer className="bg-slate-900 border-t border-slate-800 px-5 py-1.5 text-center shrink-0 flex flex-col sm:flex-row items-center justify-between text-[11px] text-slate-500 gap-2">
        <p>Wizualizator NCP • Autor: Szymon Kloskowski</p>
        <p className="font-mono text-slate-600">Kompatybilność: G-code Standard ISO / Vectric / Megaplot / InfoTEC NCP</p>
      </footer>



      {/* 4. HELP / INFORMATION MODAL */}
      {showHelpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-xl max-w-2xl w-full p-6 shadow-2xl relative">
            <h3 className="text-lg font-bold text-white mb-3 flex items-center gap-2">
              <HelpCircle className="w-5 h-5 text-indigo-400" />
              Podgląd plików NCP i G-code — Instrukcja
            </h3>
            
            <div className="space-y-4 text-slate-300 text-sm leading-relaxed overflow-y-auto max-h-[70vh] pr-2">
              <p>
                Aplikacja służy do błyskawicznego podglądu i weryfikacji geometrii ścieżek narzędziowych CNC z rozszerzeniem <strong>.ncp</strong>, <strong>.nc</strong> oraz <strong>.gcode</strong> przed puszczeniem ich na maszynę.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 space-y-2">
                  <h4 className="font-semibold text-white text-xs text-indigo-300">📁 Wczytywanie seryjne (np. 50 plików):</h4>
                  <p className="text-xs text-slate-400">
                    Kliknij szare pole pod listą plików lub przeciągnij na nie wybrane pliki NCP ze swojego komputera. Możesz zaznaczyć i przeciągnąć <strong>dowolną liczbę plików jednocześnie</strong> (np. całe zlecenie, 50 lub 100 sztuk). Wszystkie zostaną natychmiast sparsowane!
                  </p>
                </div>

                <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 space-y-2">
                  <h4 className="font-semibold text-white text-xs text-emerald-300">👁️ Szybki podgląd z listy:</h4>
                  <p className="text-xs text-slate-400">
                    Każdy wczytany plik w katalogu po lewej stronie posiada <strong>własną mini-ikonkę podglądu ścieżki geometrycznej</strong> generowaną na żywo! Dzięki temu nie musisz klikać każdego pliku z osobna, aby rozpoznać co się w nim znajduje.
                  </p>
                </div>
              </div>

              <div className="space-y-2 mt-2">
                <h4 className="font-semibold text-slate-200 text-xs">🎮 Sterowanie wizualizacją 2D:</h4>
                <ul className="list-disc pl-5 space-y-1.5 text-xs text-slate-400">
                  <li><strong>Przełączanie plików (Klawiatura):</strong> Użyj klawiszy strzałek <strong>↑ (w górę)</strong> oraz <strong>↓ (w dół)</strong> na klawiaturze, aby błyskawicznie przeskakiwać między kolejnymi plikami w katalogu.</li>
                  <li><strong>Przesuwanie (Panowanie):</strong> Kliknij lewym przyciskiem myszy na polu podglądu i po prostu przeciągaj, aby przemieścić rysunek.</li>
                  <li><strong>Skalowanie (Zoom):</strong> Użyj rolki (scrolla) myszy, aby przybliżyć lub oddalić model.</li>
                  <li><strong>Dopasowanie widoku:</strong> Kliknij dwukrotnie lewym przyciskiem myszy na płótnie podglądu lub kliknij przycisk <strong>Wyśrodkuj widok</strong>, aby automatycznie dopasować widok do okna.</li>
                </ul>
              </div>

              <div className="space-y-2">
                <h4 className="font-semibold text-slate-200 text-xs">⏱️ Symulacja pracy i optymalizator posuwów:</h4>
                <p className="text-xs text-slate-400">
                  Użyj przycisku <strong>Odtwórz (Play)</strong> na dole panelu podglądu, aby prześledzić ruch końcówki frezu linia po linii. Możesz przyspieszyć animację lub przewijać suwakiem. Na dole w panelu konfiguracji możesz zmieniać parametry posuwów roboczych swojej maszyny, aby automatycznie urealnić kalkulację pozostałego czasu pracy.
                </p>
              </div>

              <div className="space-y-2">
                <h4 className="font-semibold text-emerald-400 text-xs">🚀 Wersja Offline:</h4>
                <p className="text-xs text-slate-400">
                  Kliknij zielony przycisk <strong>Pobierz wersję offline (.html)</strong>, aby pobrać samodzielny plik, który możesz uruchomić bez dostępu do Internetu bezpośrednio przy maszynie.
                </p>
              </div>

              <div className="bg-yellow-950/20 border border-yellow-900/40 p-2.5 rounded text-xs text-yellow-400">
                <strong>Bezpieczeństwo frezowania:</strong> System automatycznie analizuje ścieżki i ostrzeże Cię, jeśli program CNC zakłada głębokie schodzenie osi Z poniżej poziomu zero (Z=0).
              </div>
            </div>

            <div className="mt-5 pt-3 border-t border-slate-800 flex justify-end">
              <button
                onClick={() => setShowHelpModal(false)}
                className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-xs font-semibold hover:bg-indigo-500 transition-all cursor-pointer"
              >
                Rozumiem, do dzieła
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
