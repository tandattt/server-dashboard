export interface ThermalReading {
  zone: string;
  label: string;
  tempC: number;
}

export interface PowerInfo {
  acOnline: boolean;
  hasBattery: boolean;
  batteryPercent: number;
  batteryStatus: string;
}

export interface DiskStat {
  device: string;
  mountpoint: string;
  fstype: string;
  total: number;
  used: number;
  free: number;
  usedPercent: number;
}

export interface NetInterfaceStat {
  name: string;
  addresses: string[];
  mac: string;
  mtu: number;
  isUp: boolean;
  bytesSent: number;
  bytesRecv: number;
  packetsSent: number;
  packetsRecv: number;
  txBytesSec: number;
  rxBytesSec: number;
}

export interface AlertItem {
  severity: 'critical' | 'warning' | 'info';
  category: string;
  message: string;
}

export interface HistoryPoint {
  ts: number;
  cpu: number;
  mem: number;
  swap: number;
  temp: number;
  netRx: number;
  netTx: number;
  diskRead: number;
  diskWrite: number;
  load1: number;
}

export interface Snapshot {
  timestamp: number;
  hostname: string;
  os: string;
  platform: string;
  kernel: string;
  arch: string;
  uptimeSec: number;
  bootTime: number;
  processCount: number;
  isRoot: boolean;
  currentUser: string;

  cpuModel: string;
  cpuCores: number;
  cpuMhz: number;
  cpuPercent: number;
  perCore: number[];
  load1: number;
  load5: number;
  load15: number;

  memTotal: number;
  memoryHardware?: {
    types?: string[];
    reportedSlots?: number;
    emptySlots?: number;
    maxCapacity?: number;
    installed?: number;
  };
  memUsed: number;
  memAvailable: number;
  memFree: number;
  memBuffers: number;
  memCached: number;
  memPercent: number;
  swapTotal: number;
  swapUsed: number;
  swapFree: number;
  swapPercent: number;

  diskReadSec: number;
  diskWriteSec: number;
  totalNetRxSec: number;
  totalNetTxSec: number;
  thermals: ThermalReading[];
  maxTempC: number;
  power: PowerInfo;
  disks: DiskStat[];
  drives?: {
    name: string;
    vendor?: string;
    model?: string;
    type?: string;
    transport?: string;
    capacity: number;
  }[];
  interfaces: NetInterfaceStat[];
  alerts: AlertItem[];
}

export interface DockerAccessStatus {
  available: boolean;
  socketPath: string;
  socketExists: boolean;
  permissionErr: boolean;
  error?: string;
  fixHint?: string;
  serverVersion?: string;
  containers: number;
  running: number;
  paused: number;
  stopped: number;
  images: number;
  storageDriver?: string;
  dockerRootDir?: string;
}

export interface AppPortStatus {
  port: number;
  bindIp: string;
  online: boolean;
  httpStatus?: number;
  latencyMs: number;
  domain?: string;
}

export interface AppExtraMetric {
  label: string;
  value: string;
}

export interface AppProject {
  id: string;
  name: string;
  category: string;
  path: string;
  techStack: string[];
  primaryCompose?: string;
  composeFiles: string[];
  composeServices: string[];
  configFiles: string[];
  ports: AppPortStatus[];
  publicDomains: string[];
  status: 'running' | 'partial' | 'stopped' | 'standalone';
  containers: string[];
  diskBytes: number;
  lastModified: string;
  extras?: AppExtraMetric[];
}

export interface DockerPortBinding {
  IP: string;
  PrivatePort: number;
  PublicPort: number;
  Type: string;
}

export interface ContainerSummary {
  id: string;
  shortId: string;
  name: string;
  image: string;
  command: string;
  created: number;
  state: string;
  status: string;
  ports: DockerPortBinding[];
  composeProject?: string;
  composeService?: string;
  composeWorkdir?: string;
  networks: string[];
  mountsCount: number;
  hasStats: boolean;
  cpuPercent: number;
  memUsage: number;
  memLimit: number;
  memPercent: number;
  netRx: number;
  netTx: number;
  pids: number;
}

export interface ImageSummary {
  id: string;
  shortId: string;
  repoTags: string[];
  created: number;
  size: number;
  containers: number;
}

export interface VolumeSummary {
  name: string;
  driver: string;
  mountpoint: string;
  createdAt: string;
}

export interface NetworkSummary {
  id: string;
  name: string;
  driver: string;
  scope: string;
  internal: boolean;
  subnet?: string;
  containers: number;
}

export interface PortEntry {
  protocol: string;
  localAddr: string;
  port: number;
  scope: 'public' | 'local' | 'interface';
  state: string;
  pid: number;
  process: string;
  command: string;
  appName: string;
  publicDomain: string;
}

export interface ConnectionSummary {
  listeningTcp: number;
  listeningUdp: number;
  publicPorts: number;
  localOnlyPorts: number;
  tcpStates: Record<string, number>;
}

export interface ProbeResult {
  target: string;
  reachable: boolean;
  latencyMs: number;
  httpStatus?: number;
  serverHeader?: string;
  error?: string;
}

export interface CloudflaredOriginRequest {
  httpHostHeader?: string;
  originServerName?: string;
  noTLSVerify?: boolean;
  http2Origin?: boolean;
  disableChunkedEncoding?: boolean;
  connectTimeout?: string;
}

export interface CloudflaredRoute {
  hostname: string;
  service: string;
  protocol: string;
  localHost?: string;
  localPort: number;
  originRequest?: CloudflaredOriginRequest;
  healthy: boolean;
  httpStatus?: number;
  latencyMs: number;
  appName?: string;
  error?: string;
}

export interface FrpProxy {
  name: string;
  type: string;
  localIp: string;
  localPort: number;
  remotePort: number;
  serverAddr: string;
  serverPort: number;
  healthy: boolean;
  latencyMs: number;
}

export interface NginxSite {
  name: string;
  path: string;
  listens: string[];
  serverName: string;
  proxyPass: string[];
  root: string;
}

export interface AgentStatus {
  name: string;
  unit: string;
  active: boolean;
  state: string;
  description: string;
}

export interface TunnelsOverview {
  tunnelName: string;
  cloudflared: CloudflaredRoute[];
  frpProxies: FrpProxy[];
  frpLogTail?: string;
  nginxSites: NginxSite[];
  agents: AgentStatus[];
}

export interface ProcessInfo {
  pid: number;
  ppid: number;
  user: string;
  name: string;
  state: string;
  cpuPercent: number;
  memPercent: number;
  rssBytes: number;
  threads: number;
  uptimeSec: number;
  command: string;
}

export interface ServiceUnit {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
  featured: boolean;
}

export interface RootSummary {
  label: string;
  path: string;
  exists: boolean;
  totalBytes: number;
  fileCount: number;
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modTime: string;
  isImage: boolean;
  isText: boolean;
  extension: string;
}

export interface BrowseResponse {
  currentPath: string;
  parentPath?: string;
  allowedRoot: string;
  entries: FileEntry[];
}

export interface AuditEntry {
  id: number;
  timestamp: string;
  actor?: string;
  category: string;
  action: string;
  target: string;
  status: string;
  detail: string;
}

export interface PermissionDef {
  id: string;
  group: string;
  label: string;
  description: string;
  highRisk?: boolean;
}

export interface ResourceScopes {
  apps?: string[];
  folders?: string[];
  tunnels?: string[];
  containers?: string[];
  services?: string[];
}

export interface ScopeOptionItem {
  id: string;
  label: string;
  meta?: string;
}

export interface ScopeOptions {
  apps: ScopeOptionItem[];
  folders: ScopeOptionItem[];
  tunnels: ScopeOptionItem[];
  containers: ScopeOptionItem[];
  services: ScopeOptionItem[];
}

export interface PermissionPreset {
  id: string;
  name: string;
  description?: string;
  role: 'admin' | 'custom';
  permissions: string[];
  scopes: ResourceScopes;
  builtIn?: boolean;
  updatedAt: number;
}

export interface UserAccountView {
  username: string;
  displayName: string;
  role: 'admin' | 'custom';
  permissions: string[];
  scopes?: ResourceScopes;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AuthSessionInfo {
  id: string;
  username: string;
  deviceType: 'mobile' | 'tablet' | 'desktop' | 'laptop' | 'native';
  deviceName: string;
  os: string;
  browser: string;
  ip: string;
  location: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  isCurrent: boolean;
}

export interface TerminalSnippet {
  id: string;
  label: string;
  command: string;
  autoEnter: boolean;
  color: 'slate' | 'cyan' | 'emerald' | 'amber' | 'rose' | 'purple';
}

export interface ScreenMonitorInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  refreshHz: number;
  x: number;
  y: number;
  scale: number;
  primary: boolean;
}

export interface ScreenStreamMeta {
  type: string;
  backend: string;
  monitors: ScreenMonitorInfo[];
  activeMonitor: string;
  logicalWidth: number;
  logicalHeight: number;
  streamWidth: number;
  streamHeight: number;
  fps: number;
  quality: number;
  scale: number;
  cursor: boolean;
  canControl: boolean;
  viewers: number;
}

