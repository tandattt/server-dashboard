import React, { useState, useEffect } from 'react';
import {
  Folder,
  FileText,
  Image as ImageIcon,
  File,
  ArrowUp,
  HardDrive,
  Terminal,
  Download,
} from 'lucide-react';
import { RootSummary, BrowseResponse, FileEntry } from '../types';
import { apiFetch, formatBytes, rawFileUrl } from '../api';
import { useFeedback } from './Feedback';

interface Props {
  initialPath?: string;
  onOpenTerminalAt: (dir: string) => void;
}

export const StorageView: React.FC<Props> = ({ initialPath, onOpenTerminalAt }) => {
  const { toast } = useFeedback();
  const [roots, setRoots] = useState<RootSummary[]>([]);
  const [browse, setBrowse] = useState<BrowseResponse | null>(null);
  const [selectedFile, setSelectedFile] = useState<FileEntry | null>(null);
  const [textPreview, setTextPreview] = useState<string>('');
  const [loadingPreview, setLoadingPreview] = useState(false);

  const loadRoots = async () => {
    try {
      const res = await apiFetch<{ roots: RootSummary[] }>('/api/storage/roots');
      setRoots(res.roots || []);
    } catch (e) {
      console.error(e);
    }
  };

  const openDir = async (dirPath: string) => {
    try {
      const res = await apiFetch<BrowseResponse>(`/api/storage/browse?path=${encodeURIComponent(dirPath)}`);
      setBrowse(res);
      setSelectedFile(null);
      setTextPreview('');
    } catch (e: any) {
      toast.error('Không thể truy cập thư mục', e.message);
    }
  };

  useEffect(() => {
    loadRoots();
    openDir(initialPath || '/home/tdat/src');
  }, [initialPath]);

  const handleEntryClick = async (entry: FileEntry) => {
    if (entry.isDir) {
      openDir(entry.path);
      return;
    }
    setSelectedFile(entry);
    setTextPreview('');
    if (entry.isText) {
      setLoadingPreview(true);
      try {
        const res = await apiFetch<{ content: string }>(
          `/api/storage/preview?path=${encodeURIComponent(entry.path)}`
        );
        setTextPreview(res.content);
      } catch (e: any) {
        setTextPreview(`Không thể đọc tệp: ${e.message}`);
      } finally {
        setLoadingPreview(false);
      }
    }
  };

  return (
    <div className="space-y-5">
      {/* Storage Bookmarks */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {roots
          .filter((r) => r.exists)
          .map((r) => (
            <button
              key={r.path}
              onClick={() => openDir(r.path)}
              className={`text-left p-3.5 rounded-2xl border transition cursor-pointer ${
                browse?.currentPath.startsWith(r.path)
                  ? 'bg-cyan-950/35 border-cyan-500/40'
                  : 'bg-slate-900/75 border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <HardDrive className="w-4 h-4 text-cyan-400 shrink-0" />
                <span className="text-xs font-mono font-bold text-emerald-400">
                  {formatBytes(r.totalBytes)}
                </span>
              </div>
              <div className="text-xs font-semibold text-slate-100 mt-2 truncate">{r.label}</div>
              <div className="text-[11px] text-slate-400 font-mono mt-0.5">{r.fileCount} tệp</div>
            </button>
          ))}
      </div>

      {/* Split Explorer & Previewer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Directory Listing */}
        <div className="lg:col-span-6 bg-slate-900/75 border border-slate-800 rounded-2xl flex flex-col max-h-[68vh]">
          <div className="p-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {browse?.parentPath && (
                <button
                  onClick={() => openDir(browse.parentPath!)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer shrink-0"
                  title="Lên thư mục cha"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
              )}
              <span className="text-xs font-mono text-cyan-300 truncate">{browse?.currentPath}</span>
            </div>

            {browse?.currentPath && (
              <button
                onClick={() => onOpenTerminalAt(browse.currentPath)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 shrink-0 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                <span>Terminal</span>
              </button>
            )}
          </div>

          <div className="overflow-y-auto divide-y divide-slate-800/60 flex-1">
            {browse?.entries?.map((e) => {
              const active = selectedFile?.path === e.path;
              return (
                <div
                  key={e.path}
                  onClick={() => handleEntryClick(e)}
                  className={`flex items-center justify-between gap-3 px-4 py-2.5 text-xs cursor-pointer transition ${
                    active ? 'bg-cyan-500/15 text-cyan-200' : 'hover:bg-slate-800/40 text-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {e.isDir ? (
                      <Folder className="w-4 h-4 text-amber-400 shrink-0" />
                    ) : e.isImage ? (
                      <ImageIcon className="w-4 h-4 text-purple-400 shrink-0" />
                    ) : e.isText ? (
                      <FileText className="w-4 h-4 text-cyan-400 shrink-0" />
                    ) : (
                      <File className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <span className="font-mono truncate">{e.name}</span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 shrink-0">
                    {e.isDir ? 'DIR' : formatBytes(e.size)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Live File / Log / Image Preview Pane */}
        <div className="lg:col-span-6 bg-slate-900/75 border border-slate-800 rounded-2xl flex flex-col max-h-[68vh]">
          {!selectedFile ? (
            <div className="flex-1 flex items-center justify-center p-10 text-xs text-slate-500 text-center">
              Chọn một tệp cấu hình, mã nguồn, nhật ký (.log) hoặc ảnh cảnh báo AI (.jpg / .png / .webp) ở bên trái để xem trực tiếp
            </div>
          ) : (
            <>
              <div className="p-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-bold font-mono text-white truncate">{selectedFile.name}</div>
                  <div className="text-[11px] text-slate-400">
                    {formatBytes(selectedFile.size)} • {new Date(selectedFile.modTime).toLocaleString('vi-VN')}
                  </div>
                </div>
                <a
                  href={rawFileUrl(selectedFile.path)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Mở / Tải về</span>
                </a>
              </div>

              <div className="flex-1 overflow-auto p-4 bg-slate-950/80 rounded-b-2xl">
                {selectedFile.isImage ? (
                  <div className="flex items-center justify-center h-full">
                    <img
                      src={rawFileUrl(selectedFile.path)}
                      alt={selectedFile.name}
                      className="max-w-full max-h-[54vh] rounded-xl border border-slate-800 object-contain"
                    />
                  </div>
                ) : selectedFile.isText ? (
                  <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap leading-relaxed">
                    {loadingPreview ? 'Đang tải nội dung...' : textPreview}
                  </pre>
                ) : (
                  <div className="p-8 text-center text-xs text-slate-400">
                    Tệp nhị phân ({selectedFile.extension || 'binary'}) — nhấn "Mở / Tải về" để tải xuống.
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
