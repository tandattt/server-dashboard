import React, { useEffect, useMemo, useState } from 'react';
import {
  Users,
  UserPlus,
  ShieldCheck,
  ShieldAlert,
  Pencil,
  Trash2,
  Check,
  X,
  Lock,
  Unlock,
  KeyRound,
  RefreshCw,
  Sliders,
  Plus,
  Layers,
  FolderKanban,
  Globe,
  Box,
  Cpu,
  Search,
  RotateCcw,
} from 'lucide-react';
import {
  PermissionDef,
  PermissionPreset,
  ResourceScopes,
  ScopeOptionItem,
  ScopeOptions,
  UserAccountView,
} from '../types';
import { apiFetch } from '../api';
import { useFeedback } from './Feedback';

const EMPTY_SCOPES: ResourceScopes = {
  apps: [],
  folders: [],
  tunnels: [],
  containers: [],
  services: [],
};

function normalizeScopes(sc?: ResourceScopes): Required<ResourceScopes> {
  return {
    apps: sc?.apps ? [...sc.apps] : [],
    folders: sc?.folders ? [...sc.folders] : [],
    tunnels: sc?.tunnels ? [...sc.tunnels] : [],
    containers: sc?.containers ? [...sc.containers] : [],
    services: sc?.services ? [...sc.services] : [],
  };
}

function summarizeScopes(sc?: ResourceScopes): string[] {
  if (!sc) return [];
  const tags: string[] = [];
  if (sc.apps?.length) tags.push(`${sc.apps.length} App`);
  if (sc.folders?.length) tags.push(`${sc.folders.length} Thư mục`);
  if (sc.tunnels?.length) tags.push(`${sc.tunnels.length} Tunnel`);
  if (sc.containers?.length) tags.push(`${sc.containers.length} Container`);
  if (sc.services?.length) tags.push(`${sc.services.length} Dịch vụ`);
  return tags;
}

type ScopeCategory = 'apps' | 'folders' | 'tunnels' | 'containers' | 'services';

const SCOPE_TABS: {
  key: ScopeCategory;
  label: string;
  icon: React.FC<{ className?: string }>;
  placeholder: string;
  allowCustom?: boolean;
  customPlaceholder?: string;
}[] = [
  {
    key: 'apps',
    label: 'Ứng dụng',
    icon: Layers,
    placeholder: 'Tìm theo tên ứng dụng...',
  },
  {
    key: 'folders',
    label: 'Thư mục',
    icon: FolderKanban,
    placeholder: 'Tìm thư mục...',
    allowCustom: true,
    customPlaceholder: 'Nhập đường dẫn tùy chỉnh (vd: /home/tdat/src/coffee)',
  },
  {
    key: 'tunnels',
    label: 'Tunnels / Domain',
    icon: Globe,
    placeholder: 'Tìm theo domain...',
    allowCustom: true,
    customPlaceholder: 'Nhập domain (vd: app.example.com)',
  },
  {
    key: 'containers',
    label: 'Containers',
    icon: Box,
    placeholder: 'Tìm theo tên container...',
  },
  {
    key: 'services',
    label: 'Systemd',
    icon: Cpu,
    placeholder: 'Tìm theo tên service...',
    allowCustom: true,
    customPlaceholder: 'Nhập tên unit (vd: nginx.service)',
  },
];

interface ScopePickerProps {
  role: 'admin' | 'custom';
  scopes: Required<ResourceScopes>;
  onChange: (next: Required<ResourceScopes>) => void;
  options: ScopeOptions;
  loadingOptions: boolean;
}

const ResourceScopePicker: React.FC<ScopePickerProps> = ({
  role,
  scopes,
  onChange,
  options,
  loadingOptions,
}) => {
  const [activeCat, setActiveCat] = useState<ScopeCategory>('apps');
  const [search, setSearch] = useState('');
  const [customVal, setCustomVal] = useState('');

  if (role === 'admin') {
    return (
      <div className="bg-indigo-500/8 border border-indigo-500/25 rounded-xl p-3 text-xs text-indigo-200 flex items-center gap-2">
        <ShieldCheck className="w-4 h-4 text-indigo-400 shrink-0" />
        <span>
          Vai trò <strong>Toàn quyền Admin</strong> luôn có quyền truy cập <strong>FULL</strong> mọi Ứng dụng, Thư mục, Tunnel, Container và Dịch vụ.
        </span>
      </div>
    );
  }

  const tabMeta = SCOPE_TABS.find((t) => t.key === activeCat)!;
  const selectedList = scopes[activeCat] || [];
  const selectedSet = new Set(selectedList);

  // Merge discovered options with any custom-entered items already selected
  const discovered: ScopeOptionItem[] = options[activeCat] || [];
  const mergedOptions: ScopeOptionItem[] = [...discovered];
  for (const val of selectedList) {
    if (!mergedOptions.some((o) => o.id === val)) {
      mergedOptions.unshift({ id: val, label: val, meta: 'Tùy chỉnh' });
    }
  }

  const q = search.trim().toLowerCase();
  const filtered = q
    ? mergedOptions.filter(
        (o) =>
          o.label.toLowerCase().includes(q) ||
          o.id.toLowerCase().includes(q) ||
          (o.meta || '').toLowerCase().includes(q)
      )
    : mergedOptions;

  const toggleItem = (id: string) => {
    const next = new Set(selectedList);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange({ ...scopes, [activeCat]: Array.from(next) });
  };

  const resetCategoryToFull = () => {
    onChange({ ...scopes, [activeCat]: [] });
  };

  const addCustomItem = () => {
    const v = customVal.trim();
    if (!v) return;
    if (!selectedSet.has(v)) {
      onChange({ ...scopes, [activeCat]: [...selectedList, v] });
    }
    setCustomVal('');
  };

  return (
    <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-bold text-white flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-cyan-400" />
            <span>Phạm vi Tài nguyên Chi tiết</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Mặc định là <span className="text-emerald-300 font-semibold">FULL (không giới hạn)</span> nếu bạn không chọn mục nào trong từng nhóm.
          </p>
        </div>
        {selectedList.length > 0 && (
          <button
            type="button"
            onClick={resetCategoryToFull}
            className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Đặt lại {tabMeta.label} về FULL</span>
          </button>
        )}
      </div>

      {/* Category tabs */}
      <div className="flex flex-wrap gap-1.5">
        {SCOPE_TABS.map((t) => {
          const Icon = t.icon;
          const cnt = scopes[t.key].length;
          const isActive = activeCat === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setActiveCat(t.key);
                setSearch('');
                setCustomVal('');
              }}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border cursor-pointer transition ${
                isActive
                  ? 'bg-cyan-500/15 border-cyan-500/45 text-cyan-200'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${
                  cnt === 0
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                {cnt === 0 ? 'FULL' : cnt}
              </span>
            </button>
          );
        })}
      </div>

      {/* Search + Optional Custom Path/Item */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tabMeta.placeholder}
            className="w-full pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-cyan-500"
          />
        </div>
        {tabMeta.allowCustom && (
          <div className="flex items-center gap-1.5 flex-1 min-w-[220px]">
            <input
              value={customVal}
              onChange={(e) => setCustomVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addCustomItem();
                }
              }}
              placeholder={tabMeta.customPlaceholder}
              className="flex-1 px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:border-cyan-500"
            />
            <button
              type="button"
              onClick={addCustomItem}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-cyan-300 font-semibold flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Thêm</span>
            </button>
          </div>
        )}
      </div>

      {/* Options grid */}
      <div className="max-h-48 overflow-y-auto pr-1 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        {loadingOptions ? (
          <div className="col-span-full text-center py-4 text-xs text-slate-500">
            Đang quét danh sách tài nguyên trên server...
          </div>
        ) : filtered.length === 0 ? (
          <div className="col-span-full text-center py-4 text-xs text-slate-500">
            Không có mục nào phù hợp.
          </div>
        ) : (
          filtered.map((item) => {
            const checked = selectedSet.has(item.id);
            return (
              <label
                key={item.id}
                onClick={(e) => {
                  e.preventDefault();
                  toggleItem(item.id);
                }}
                className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border cursor-pointer transition text-xs ${
                  checked
                    ? 'bg-cyan-500/12 border-cyan-500/40 text-white'
                    : 'bg-slate-900/70 border-slate-800/80 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div
                  className={`w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 ${
                    checked
                      ? 'bg-cyan-500 border-cyan-400 text-slate-950'
                      : 'border-slate-600 bg-slate-950'
                  }`}
                >
                  {checked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[11px] truncate" title={item.label}>
                    {item.label}
                  </div>
                  {item.meta && (
                    <div className="text-[10px] text-slate-500 truncate">{item.meta}</div>
                  )}
                </div>
              </label>
            );
          })
        )}
      </div>
    </div>
  );
};

export const UsersView: React.FC<{ currentUsername: string }> = ({ currentUsername }) => {
  const { toast, confirmDialog } = useFeedback();

  const [activeTab, setActiveTab] = useState<'users' | 'presets'>('users');
  const [users, setUsers] = useState<UserAccountView[]>([]);
  const [catalog, setCatalog] = useState<PermissionDef[]>([]);
  const [presets, setPresets] = useState<PermissionPreset[]>([]);
  const [scopeOptions, setScopeOptions] = useState<ScopeOptions>({
    apps: [],
    folders: [],
    tunnels: [],
    containers: [],
    services: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadingScopes, setLoadingScopes] = useState(true);
  const [saving, setSaving] = useState(false);

  // User editor state
  const [mode, setMode] = useState<'create' | 'edit'>('create');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'custom'>('custom');
  const [enabled, setEnabled] = useState(true);
  const [selectedPerms, setSelectedPerms] = useState<Set<string>>(new Set());
  const [userScopes, setUserScopes] = useState<Required<ResourceScopes>>(normalizeScopes(EMPTY_SCOPES));

  // Preset editor state
  const [presetMode, setPresetMode] = useState<'create' | 'edit'>('create');
  const [presetId, setPresetId] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presetDesc, setPresetDesc] = useState('');
  const [presetRole, setPresetRole] = useState<'admin' | 'custom'>('custom');
  const [presetPerms, setPresetPerms] = useState<Set<string>>(new Set());
  const [presetScopes, setPresetScopes] = useState<Required<ResourceScopes>>(normalizeScopes(EMPTY_SCOPES));
  const [savingPreset, setSavingPreset] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    setLoadingScopes(true);
    try {
      const res = await apiFetch<{
        users: UserAccountView[];
        permissions: PermissionDef[];
        presets: PermissionPreset[];
      }>('/api/users');
      setUsers(res.users || []);
      setCatalog(res.permissions || []);
      const loadedPresets = res.presets || [];
      setPresets(loadedPresets);

      // Initialize default perms for create mode from first preset if empty
      if (mode === 'create' && selectedPerms.size === 0 && loadedPresets.length > 0) {
        const def = loadedPresets.find((p) => p.id === 'viewer') || loadedPresets[0];
        setSelectedPerms(new Set(def.permissions));
        setUserScopes(normalizeScopes(def.scopes));
      }
    } catch (e: any) {
      toast.error('Không thể tải danh sách tài khoản', e.message);
    } finally {
      setLoading(false);
    }

    try {
      const opts = await apiFetch<ScopeOptions>('/api/users/scope-options');
      setScopeOptions({
        apps: opts.apps || [],
        folders: opts.folders || [],
        tunnels: opts.tunnels || [],
        containers: opts.containers || [],
        services: opts.services || [],
      });
    } catch {
      // Non-fatal
    } finally {
      setLoadingScopes(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const groupedPerms = useMemo(() => {
    const groups: { name: string; items: PermissionDef[] }[] = [];
    const map = new Map<string, PermissionDef[]>();
    for (const p of catalog) {
      if (!map.has(p.group)) {
        const arr: PermissionDef[] = [];
        map.set(p.group, arr);
        groups.push({ name: p.group, items: arr });
      }
      map.get(p.group)!.push(p);
    }
    return groups;
  }, [catalog]);

  // --- User actions ---
  const startCreateUser = () => {
    setMode('create');
    setUsername('');
    setDisplayName('');
    setPassword('');
    setRole('custom');
    setEnabled(true);
    const def = presets.find((p) => p.id === 'viewer') || presets[0];
    setSelectedPerms(new Set(def ? def.permissions : []));
    setUserScopes(normalizeScopes(def?.scopes));
  };

  const startEditUser = (u: UserAccountView) => {
    setMode('edit');
    setUsername(u.username);
    setDisplayName(u.displayName);
    setPassword('');
    setRole(u.role);
    setEnabled(u.enabled);
    setSelectedPerms(new Set(u.permissions));
    setUserScopes(normalizeScopes(u.scopes));
  };

  const applyPresetToUser = (preset: PermissionPreset) => {
    setRole(preset.role);
    if (preset.role === 'admin') {
      setSelectedPerms(new Set(catalog.map((p) => p.id)));
      setUserScopes(normalizeScopes(EMPTY_SCOPES));
    } else {
      setSelectedPerms(new Set(preset.permissions));
      setUserScopes(normalizeScopes(preset.scopes));
    }
    toast.info(`Đã áp dụng mẫu "${preset.name}"`, 'Bạn có thể tùy chỉnh thêm trước khi lưu');
  };

  const toggleUserPerm = (id: string) => {
    if (role === 'admin') setRole('custom');
    setSelectedPerms((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSubmitUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const payload = {
        username: username.trim(),
        displayName: displayName.trim() || username.trim(),
        password,
        role,
        permissions: role === 'admin' ? catalog.map((p) => p.id) : Array.from(selectedPerms),
        scopes: role === 'admin' ? EMPTY_SCOPES : userScopes,
        enabled,
      };
      if (mode === 'create') {
        const res = await apiFetch<{ users: UserAccountView[] }>('/api/users', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setUsers(res.users || []);
        toast.success('Đã tạo tài khoản mới', payload.username);
        startCreateUser();
      } else {
        const res = await apiFetch<{ users: UserAccountView[] }>('/api/users', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setUsers(res.users || []);
        toast.success('Đã cập nhật tài khoản & phân quyền', payload.username);
        setPassword('');
      }
    } catch (err: any) {
      toast.error(mode === 'create' ? 'Tạo tài khoản thất bại' : 'Cập nhật thất bại', err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteUser = async (u: UserAccountView) => {
    const ok = await confirmDialog({
      title: 'Xóa tài khoản người dùng',
      target: `${u.username} (${u.displayName})`,
      message: 'Tài khoản này sẽ bị xóa vĩnh viễn và toàn bộ phiên đăng nhập đang hoạt động của họ sẽ bị thu hồi ngay lập tức.',
      confirmText: 'Xóa tài khoản',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      const res = await apiFetch<{ users: UserAccountView[] }>(
        `/api/users?username=${encodeURIComponent(u.username)}`,
        { method: 'DELETE' }
      );
      setUsers(res.users || []);
      if (mode === 'edit' && username === u.username) {
        startCreateUser();
      }
      toast.success('Đã xóa tài khoản', u.username);
    } catch (err: any) {
      toast.error('Không thể xóa tài khoản', err.message);
    }
  };

  // --- Preset actions ---
  const startCreatePreset = () => {
    setPresetMode('create');
    setPresetId('');
    setPresetName('');
    setPresetDesc('');
    setPresetRole('custom');
    setPresetPerms(new Set(['overview.view', 'apps.view', 'storage.view']));
    setPresetScopes(normalizeScopes(EMPTY_SCOPES));
  };

  const startEditPreset = (p: PermissionPreset) => {
    setPresetMode('edit');
    setPresetId(p.id);
    setPresetName(p.name);
    setPresetDesc(p.description || '');
    setPresetRole(p.role);
    setPresetPerms(new Set(p.permissions));
    setPresetScopes(normalizeScopes(p.scopes));
  };

  const togglePresetPerm = (id: string) => {
    if (presetRole === 'admin') setPresetRole('custom');
    setPresetPerms((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSubmitPreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPreset) return;
    setSavingPreset(true);
    try {
      const payload = {
        id: presetMode === 'edit' ? presetId : '',
        name: presetName.trim(),
        description: presetDesc.trim(),
        role: presetRole,
        permissions: presetRole === 'admin' ? catalog.map((p) => p.id) : Array.from(presetPerms),
        scopes: presetRole === 'admin' ? EMPTY_SCOPES : presetScopes,
      };
      const res = await apiFetch<{ presets: PermissionPreset[]; preset: PermissionPreset }>(
        '/api/users/presets',
        {
          method: presetMode === 'create' ? 'POST' : 'PUT',
          body: JSON.stringify(payload),
        }
      );
      setPresets(res.presets || []);
      toast.success(
        presetMode === 'create' ? 'Đã tạo mẫu quyền nhanh mới' : 'Đã cập nhật mẫu quyền nhanh',
        res.preset?.name || payload.name
      );
      if (presetMode === 'create') {
        startCreatePreset();
      }
    } catch (err: any) {
      toast.error('Lưu mẫu quyền thất bại', err.message);
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeletePreset = async (p: PermissionPreset) => {
    const ok = await confirmDialog({
      title: 'Xóa mẫu quyền nhanh',
      target: p.name,
      message: 'Mẫu quyền này sẽ bị xóa khỏi danh sách chọn nhanh (không ảnh hưởng tới các tài khoản đã tạo trước đó).',
      confirmText: 'Xóa mẫu',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      const res = await apiFetch<{ presets: PermissionPreset[] }>(
        `/api/users/presets?id=${encodeURIComponent(p.id)}`,
        { method: 'DELETE' }
      );
      setPresets(res.presets || []);
      if (presetMode === 'edit' && presetId === p.id) {
        startCreatePreset();
      }
      toast.success('Đã xóa mẫu quyền', p.name);
    } catch (err: any) {
      toast.error('Không thể xóa mẫu quyền', err.message);
    }
  };

  const renderPermissionMatrix = (
    curRole: 'admin' | 'custom',
    curPerms: Set<string>,
    onToggle: (id: string) => void
  ) => (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-white flex items-center gap-1.5">
          <ShieldCheck className="w-4 h-4 text-cyan-400" />
          <span>Phân quyền chi tiết theo từng tính năng</span>
        </span>
        <span className="text-[11px] font-mono text-cyan-300">
          Đã chọn {curRole === 'admin' ? catalog.length : curPerms.size}/{catalog.length} quyền
        </span>
      </div>

      <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
        {groupedPerms.map((grp) => (
          <div key={grp.name} className="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              {grp.name}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {grp.items.map((p) => {
                const checked = curRole === 'admin' || curPerms.has(p.id);
                return (
                  <label
                    key={p.id}
                    onClick={(e) => {
                      e.preventDefault();
                      onToggle(p.id);
                    }}
                    className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition ${
                      checked
                        ? p.highRisk
                          ? 'bg-amber-500/10 border-amber-500/40'
                          : 'bg-cyan-500/10 border-cyan-500/35'
                        : 'bg-slate-900/60 border-slate-800/80 hover:border-slate-700'
                    }`}
                  >
                    <div
                      className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                        checked
                          ? p.highRisk
                            ? 'bg-amber-500 border-amber-400 text-slate-950'
                            : 'bg-cyan-500 border-cyan-400 text-slate-950'
                          : 'border-slate-600 bg-slate-950'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3 stroke-[3]" />}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white flex items-center gap-1.5 flex-wrap">
                        <span>{p.label}</span>
                        {p.highRisk && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] font-bold">
                            <ShieldAlert className="w-2.5 h-2.5" />
                            Quyền cao
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 leading-snug mt-0.5">
                        {p.description}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Header + Mode Switcher */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-500/20 to-indigo-500/20 border border-cyan-500/30 flex items-center justify-center">
            <Users className="w-5 h-5 text-cyan-400" />
          </div>
          <div>
            <h2 className="text-base font-bold text-white">Quản lý Tài khoản & Phân quyền Chi tiết (RBAC)</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Phân quyền theo tính năng và phạm vi tài nguyên cụ thể (App, Thư mục, Tunnel, Container, Systemd — mặc định FULL nếu không chọn).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-slate-950 border border-slate-800 p-1 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('users')}
              className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                activeTab === 'users'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Tài khoản ({users.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('presets')}
              className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                activeTab === 'presets'
                  ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/35'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>Mẫu quyền nhanh ({presets.length})</span>
            </button>
          </div>

          <button
            onClick={loadAll}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Tải lại</span>
          </button>

          {activeTab === 'users' ? (
            <button
              onClick={startCreateUser}
              className="px-3.5 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Tạo tài khoản</span>
            </button>
          ) : (
            <button
              onClick={startCreatePreset}
              className="px-3.5 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tạo mẫu mới</span>
            </button>
          )}
        </div>
      </div>

      {activeTab === 'users' ? (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left: User Accounts List */}
          <div className="xl:col-span-4 bg-slate-900/75 border border-slate-800 rounded-2xl overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <span className="text-xs font-bold text-white">Danh sách tài khoản ({users.length})</span>
              <span className="text-[11px] text-slate-400">Chọn để sửa quyền</span>
            </div>

            <div className="divide-y divide-slate-800/70">
              {users.map((u) => {
                const isSelected = mode === 'edit' && username === u.username;
                const isSelf = u.username.toLowerCase() === currentUsername.toLowerCase();
                const scopeTags = summarizeScopes(u.scopes);
                return (
                  <div
                    key={u.username}
                    onClick={() => startEditUser(u)}
                    className={`px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer transition ${
                      isSelected ? 'bg-cyan-500/12 border-l-2 border-cyan-400' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-bold font-mono text-white">{u.username}</span>
                        {isSelf && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-[10px] font-semibold">
                            Bạn
                          </span>
                        )}
                        {u.role === 'admin' ? (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/35 text-[10px] font-semibold">
                            Toàn quyền Admin
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 text-[10px] font-mono">
                            {u.permissions.length}/{catalog.length || 17} quyền
                          </span>
                        )}
                        {!u.enabled && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/35 text-[10px] font-semibold">
                            Đang khóa
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400 truncate">{u.displayName}</div>
                      {u.role !== 'admin' && (
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          {scopeTags.length === 0 ? (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300/90 border border-emerald-500/25 text-[10px]">
                              Phạm vi: FULL
                            </span>
                          ) : (
                            scopeTags.map((tg) => (
                              <span
                                key={tg}
                                className="px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-300 border border-amber-500/30 text-[10px] font-mono"
                              >
                                {tg}
                              </span>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => startEditUser(u)}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-cyan-300 cursor-pointer"
                        title="Sửa phân quyền & mật khẩu"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {!isSelf && (
                        <button
                          onClick={() => handleDeleteUser(u)}
                          className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 cursor-pointer"
                          title="Xóa tài khoản"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Create / Edit User */}
          <form
            onSubmit={handleSubmitUser}
            className="xl:col-span-8 bg-slate-900/75 border border-slate-800 rounded-2xl p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                {mode === 'create' ? (
                  <>
                    <UserPlus className="w-4 h-4 text-cyan-400" />
                    <span>Tạo Tài khoản Mới</span>
                  </>
                ) : (
                  <>
                    <Pencil className="w-4 h-4 text-amber-400" />
                    <span>
                      Chỉnh sửa Tài khoản: <code className="text-cyan-300">{username}</code>
                    </span>
                  </>
                )}
              </h3>

              {mode === 'edit' && (
                <button
                  type="button"
                  onClick={startCreateUser}
                  className="text-xs text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Chuyển sang tạo mới</span>
                </button>
              )}
            </div>

            {/* Credentials */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Tên đăng nhập *</label>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={mode === 'edit'}
                  placeholder="vd: dev_hung"
                  required
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-white font-mono disabled:opacity-60 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Tên hiển thị</label>
                <input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="vd: Nguyễn Văn Hùng"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1 flex items-center gap-1">
                  <KeyRound className="w-3 h-3 text-amber-400" />
                  <span>
                    {mode === 'create'
                      ? 'Mật khẩu (>= 8 ký tự) *'
                      : 'Đặt lại mật khẩu (để trống nếu giữ)'}
                  </span>
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required={mode === 'create'}
                  placeholder="••••••••"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>

            {/* Dynamic Quick Presets Bar + Active Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-950/70 border border-slate-800 rounded-xl p-3 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400 font-medium mr-1">Mẫu quyền nhanh:</span>
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPresetToUser(p)}
                    title={p.description || p.name}
                    className={`px-2.5 py-1 rounded-lg border cursor-pointer transition ${
                      p.role === 'admin'
                        ? 'bg-indigo-500/20 hover:bg-indigo-500/30 border-indigo-500/35 text-indigo-200'
                        : p.builtIn
                        ? 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                        : 'bg-cyan-500/15 hover:bg-cyan-500/25 border-cyan-500/30 text-cyan-200'
                    }`}
                  >
                    {p.name}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setActiveTab('presets')}
                  className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-dashed border-slate-700 text-slate-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
                  title="Thêm hoặc chỉnh sửa Mẫu quyền nhanh"
                >
                  <Sliders className="w-3 h-3" />
                  <span>Cấu hình mẫu</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setEnabled((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border font-semibold cursor-pointer transition ${
                  enabled
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                }`}
              >
                {enabled ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                <span>{enabled ? 'Đang kích hoạt' : 'Tạm khóa tài khoản'}</span>
              </button>
            </div>

            {/* Module Permissions */}
            {renderPermissionMatrix(role, selectedPerms, toggleUserPerm)}

            {/* Granular Resource Scopes */}
            <ResourceScopePicker
              role={role}
              scopes={userScopes}
              onChange={setUserScopes}
              options={scopeOptions}
              loadingOptions={loadingScopes}
            />

            {/* Submit */}
            <div className="pt-2 border-t border-slate-800 flex items-center justify-end gap-2">
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>
                  {saving
                    ? 'Đang lưu...'
                    : mode === 'create'
                    ? 'Tạo tài khoản'
                    : 'Lưu thay đổi tài khoản'}
                </span>
              </button>
            </div>
          </form>
        </div>
      ) : (
        /* PRESETS MANAGER TAB */
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left: Presets List */}
          <div className="xl:col-span-4 bg-slate-900/75 border border-slate-800 rounded-2xl overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <span className="text-xs font-bold text-white">Danh sách Mẫu quyền nhanh ({presets.length})</span>
              <span className="text-[11px] text-slate-400">Chọn để sửa</span>
            </div>

            <div className="divide-y divide-slate-800/70">
              {presets.map((p) => {
                const isSelected = presetMode === 'edit' && presetId === p.id;
                const scopeTags = summarizeScopes(p.scopes);
                return (
                  <div
                    key={p.id}
                    onClick={() => startEditPreset(p)}
                    className={`px-4 py-3.5 flex items-start justify-between gap-3 cursor-pointer transition ${
                      isSelected ? 'bg-indigo-500/12 border-l-2 border-indigo-400' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-bold text-white">{p.name}</span>
                        {p.builtIn && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 text-[10px]">
                            Mặc định
                          </span>
                        )}
                        {p.role === 'admin' ? (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/35 text-[10px] font-semibold">
                            Admin
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-[10px] font-mono">
                            {p.permissions.length}/{catalog.length || 17} quyền
                          </span>
                        )}
                      </div>
                      {p.description && (
                        <div className="text-xs text-slate-400 line-clamp-2">{p.description}</div>
                      )}
                      {p.role !== 'admin' && (
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          {scopeTags.length === 0 ? (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300/90 border border-emerald-500/25 text-[10px]">
                              Phạm vi: FULL
                            </span>
                          ) : (
                            scopeTags.map((tg) => (
                              <span
                                key={tg}
                                className="px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-300 border border-amber-500/30 text-[10px] font-mono"
                              >
                                {tg}
                              </span>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => startEditPreset(p)}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-indigo-300 cursor-pointer"
                        title="Sửa mẫu quyền"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {presets.length > 1 && (
                        <button
                          onClick={() => handleDeletePreset(p)}
                          className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 cursor-pointer"
                          title="Xóa mẫu quyền"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Create / Edit Preset */}
          <form
            onSubmit={handleSubmitPreset}
            className="xl:col-span-8 bg-slate-900/75 border border-slate-800 rounded-2xl p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                {presetMode === 'create' ? (
                  <>
                    <Plus className="w-4 h-4 text-indigo-400" />
                    <span>Tạo Mẫu quyền nhanh Mới</span>
                  </>
                ) : (
                  <>
                    <Pencil className="w-4 h-4 text-amber-400" />
                    <span>
                      Chỉnh sửa Mẫu: <span className="text-indigo-300">{presetName}</span>
                    </span>
                  </>
                )}
              </h3>
              {presetMode === 'edit' && (
                <button
                  type="button"
                  onClick={startCreatePreset}
                  className="text-xs text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Tạo mẫu mới</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Tên mẫu quyền *</label>
                <input
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder="vd: Dev dự án Coffee"
                  required
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">Mô tả ngắn</label>
                <input
                  value={presetDesc}
                  onChange={(e) => setPresetDesc(e.target.value)}
                  placeholder="vd: Chỉ quản lý app coffee, thư mục /home/tdat/src/coffee và domain coffee"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 bg-slate-950/70 border border-slate-800 rounded-xl p-2.5 text-xs">
              <span className="text-slate-400 font-medium">Loại vai trò:</span>
              <button
                type="button"
                onClick={() => setPresetRole('custom')}
                className={`px-3 py-1 rounded-lg border cursor-pointer font-semibold ${
                  presetRole === 'custom'
                    ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                    : 'bg-slate-900 border-slate-800 text-slate-400'
                }`}
              >
                Tùy chỉnh chi tiết
              </button>
              <button
                type="button"
                onClick={() => {
                  setPresetRole('admin');
                  setPresetPerms(new Set(catalog.map((p) => p.id)));
                  setPresetScopes(normalizeScopes(EMPTY_SCOPES));
                }}
                className={`px-3 py-1 rounded-lg border cursor-pointer font-semibold ${
                  presetRole === 'admin'
                    ? 'bg-indigo-500/20 border-indigo-500/40 text-indigo-200'
                    : 'bg-slate-900 border-slate-800 text-slate-400'
                }`}
              >
                Toàn quyền Admin
              </button>
            </div>

            {renderPermissionMatrix(presetRole, presetPerms, togglePresetPerm)}

            <ResourceScopePicker
              role={presetRole}
              scopes={presetScopes}
              onChange={setPresetScopes}
              options={scopeOptions}
              loadingOptions={loadingScopes}
            />

            <div className="pt-2 border-t border-slate-800 flex items-center justify-end gap-2">
              <button
                type="submit"
                disabled={savingPreset}
                className="px-5 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>
                  {savingPreset
                    ? 'Đang lưu...'
                    : presetMode === 'create'
                    ? 'Lưu mẫu quyền mới'
                    : 'Cập nhật mẫu quyền'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
