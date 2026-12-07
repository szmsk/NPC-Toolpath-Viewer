/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { MachineSettings, ParsedGCode } from '../types';
import { parseGCode } from './gcodeParser';

export interface FileWithPath {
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

export function isLikelyGCodeOrTextFile(filename: string): boolean {
  if (
    filename.startsWith('.') ||
    filename.startsWith('Thumbs.db') ||
    filename.toLowerCase() === 'desktop.ini'
  ) {
    return false;
  }
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  if (IGNORED_EXTENSIONS.has(ext)) {
    return false;
  }
  return true;
}

/**
 * Extracts dropped files and recursively traverses dropped folders.
 * Snapshots DataTransfer synchronously before any async FileSystemEntry calls
 * so browsers do not clear DataTransferItemList mid-traversal.
 */
export async function extractFilesFromDataTransfer(
  dataTransfer: DataTransfer | null
): Promise<FileWithPath[]> {
  if (!dataTransfer) return [];

  const result: FileWithPath[] = [];
  const items = dataTransfer.items;
  const rawFallbackFiles = dataTransfer.files ? Array.from(dataTransfer.files) : [];

  const entries: FileSystemEntry[] = [];
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && typeof item.webkitGetAsEntry === 'function') {
        const entry = item.webkitGetAsEntry();
        if (entry) {
          entries.push(entry);
        }
      }
    }
  }

  if (entries.length > 0) {
    async function processEntry(entry: FileSystemEntry, currentPath: string): Promise<void> {
      if (entry.isFile) {
        const fileEntry = entry as FileSystemFileEntry;
        await new Promise<void>((resolve) => {
          fileEntry.file(
            (file: File) => {
              const fullRel = currentPath
                ? `${currentPath}/${file.name}`
                : (file.webkitRelativePath || file.name);
              result.push({ file, relativePath: fullRel });
              resolve();
            },
            () => resolve()
          );
        });
      } else if (entry.isDirectory) {
        const dirEntry = entry as FileSystemDirectoryEntry;
        const dirReader = dirEntry.createReader();
        const nextPath = currentPath ? `${currentPath}/${dirEntry.name}` : dirEntry.name;

        const readBatch = async (): Promise<void> => {
          const batch: FileSystemEntry[] = await new Promise((resolve) => {
            dirReader.readEntries(
              (entriesList) => resolve(entriesList || []),
              () => resolve([])
            );
          });

          if (batch && batch.length > 0) {
            for (const child of batch) {
              await processEntry(child, nextPath);
            }
            await readBatch();
          }
        };

        await readBatch();
      }
    }

    for (const entry of entries) {
      await processEntry(entry, '');
    }

    if (result.length > 0) {
      return result;
    }
  }

  for (const f of rawFallbackFiles) {
    result.push({
      file: f,
      relativePath: f.webkitRelativePath || f.name,
    });
  }

  return result;
}

export async function readAndParseFiles(
  filesWithPaths: FileWithPath[],
  settings: MachineSettings
): Promise<ParsedGCode[]> {
  const validFiles = filesWithPaths.filter(({ file }) => isLikelyGCodeOrTextFile(file.name));
  if (validFiles.length === 0) return [];

  const promises = validFiles.map(({ file, relativePath }) => {
    return new Promise<ParsedGCode>((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const text = (e.target?.result as string) || '';
        resolve(parseGCode(file.name, text, file.size, settings, relativePath));
      };
      reader.onerror = () => {
        resolve(parseGCode(file.name, '', file.size, settings, relativePath));
      };
      reader.readAsText(file);
    });
  });

  return Promise.all(promises);
}
