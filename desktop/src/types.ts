import type { CompStrategy, HeroCarryStrategyRule } from '../shared/compStrategy';
import type { CompVariantRule } from '../shared/compVariants';
import type { ItemCategory, ItemFallbackReason } from '../shared/itemRecognition';

export type { ItemCategory, ItemFallbackReason };

export type AiProvider = 'gemini' | 'openai';
export type TierGrade = 'S' | 'A' | 'B' | 'C' | 'D';

export interface HudCalibration {
  shopYOffset: number;
  augmentYOffset: number;
  showBoxes: boolean;
  regions?: Record<string, NormalizedBox>;
  captureMode?: 'window' | 'screen';
  screenRegions?: Record<string, NormalizedBox>;
}

export interface CalibrationCapture {
  captureMode: 'window' | 'screen';
  imageDataUrl: string;
  width: number;
  height: number;
  boxes: Record<string, NormalizedBox>;
}

export interface OverlayConfig {
  provider: AiProvider;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  opacity: number;
  autoSendOnHotkey: boolean;
  alwaysOnTop: boolean;
  autoScanEnabled: boolean;
  autoVlmRosterSync: boolean;
  playerName: string;
  scanIntervalMs: number;
  showOnScreenHud: boolean;
  lowSpecMode: boolean;
  pinnedCompId: string | null;
  calibration: HudCalibration;
  autoUpdateDataPack: boolean;
  dataPackBaseUrl: string;
  autoCheckAppUpdate: boolean;
}

export interface UnlockCondition {
  name: string;
  description: string;
  required_value: number;
}

export interface ChampionEntry {
  id: string;
  name: string;
  cost: number;
  tier: number;
  icon: string;
  splash: string;
  unlockable: boolean;
  unlock?: {
    required_level: number;
    requires_post_combat: boolean;
    field_in_combat: boolean;
    conditions: UnlockCondition[];
  };
}

export interface TraitEntry {
  id: string;
  name: string;
  unique: boolean;
  image: string;
}

export interface BaseComponentEntry {
  id: string;
  name: string;
  short_name: string;
  image: string;
}

export interface CraftableItemEntry {
  id: string;
  name: string;
  components: string[];
  component_names: string[];
  image: string;
}

export interface CatalogItemEntry {
  id: string;
  name: string;
  image: string;
}

export interface AugmentEntry {
  id: string;
  name: string;
  description: string;
  image: string;
}

export interface EncounterEntry {
  id: string;
  name: string;
}

export interface CompRoleUnit {
  champion_id: string;
  role: string;
  bis_items: string[];
  alt_items?: string[];
}

export interface CompGuide {
  id: string;
  name: string;
  style: string;
  damage_type: string;
  difficulty: string;
  summary: string;
  key_components: string[];
  traits_summary: string;
  core_units: string[];
  unlock_targets: string[];
  carries: CompRoleUnit[];
  tanks: CompRoleUnit[];
  conditions: string;
  recommended_augments: string[];
  recommended_augment_ids?: string[];
  recommended_augment_notes?: Record<string, string>;
  stage_plan: Record<string, string>;
  team_code: string;
}

export interface StageGuideItem {
  stage: string;
  check: string;
  action: string;
}

export interface EconomyBenchmarkRound {
  round: string;
  stage: number;
  expectedLevel: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  note: string;
}

export interface EconomyBenchmarksConfig {
  note?: string;
  level_ahead_gold_bonus?: number;
  level_behind_gold_penalty?: number;
  default_round_by_stage?: Record<string, string>;
  rounds: EconomyBenchmarkRound[];
}

export interface DataPackStatus {
  source: 'hot_update' | 'bundled';
  set: number;
  setCode: string;
  titleZhTw: string;
  patch: string;
  livePatch: string;
  dataDragonBuild: string;
  packVersion: string;
  updatedAt: string;
  activeDir: string;
}

export interface DataPackUpdateResult {
  status: 'updated' | 'up_to_date' | 'error';
  message: string;
  pack: DataPackStatus;
  remotePackVersion?: string;
}

export interface UnlockDeadlineRule {
  champion_id: string;
  condition_name?: string;
  before_round: string;
  label_zh_tw: string;
  reminder_zh_tw?: string;
}

export interface UnlockExclusivePairRule {
  champion_ids: [string, string];
  display_prefixes?: Record<string, string>;
}

export interface UnlockRulesConfig {
  deadlines?: UnlockDeadlineRule[];
  exclusive_pairs?: UnlockExclusivePairRule[];
}

export interface ActivationProfileConfig {
  activation_level: number;
  max_viable_level: number;
  label: string;
  stage: string;
  how_to_play: {
    early: string;
    spike: string;
    late: string;
    missed: string;
  };
}

export interface S19Rules {
  set: number;
  title_zh_tw: string;
  patch: string;
  checked_on: string;
  shop: {
    cost_order?: number[];
    slot_odds_percent_by_level: Record<string, number[]>;
    pool_copies_per_champion: Record<string, number>;
    legendary_pool_note: string;
  };
  experience: {
    xp_to_next_level: Record<string, number>;
  };
  set_mechanics: {
    unlockables: {
      total_champions: number;
      unlockable_count: number;
      rules_zh_tw: string[];
    };
    prismatic_quests: {
      traits: string[];
      rule_zh_tw: string;
    };
  };
  stage_decision_guide: StageGuideItem[];
  economy_benchmarks?: EconomyBenchmarksConfig;
  hero_carry_strategies?: HeroCarryStrategyRule[];
  comp_variants?: CompVariantRule[];
  unlock_rules?: UnlockRulesConfig;
  activation_profiles?: Record<string, ActivationProfileConfig>;
  riot_policy_note: string;
}

export interface S19DataBundle {
  current: {
    set: number;
    set_code?: string;
    title_zh_tw: string;
    patch: string;
    live_patch?: string;
    data_dragon_build?: string;
    pack_version?: string;
    checked_on: string;
    updated_at?: string;
  };
  catalog: {
    set: number;
    patch: string;
    title_zh_tw: string;
    data_dragon_build: string;
    champions: ChampionEntry[];
    traits: TraitEntry[];
    components: BaseComponentEntry[];
    craftable_items: CraftableItemEntry[];
    items?: CatalogItemEntry[];
    augments: AugmentEntry[];
    encounters: EncounterEntry[];
  };
  rules: S19Rules;
  comps: {
    set: number;
    patch: string;
    note: string;
    comps: CompGuide[];
  };
}

export interface RankedMetrics {
  games: number;
  avgPlace: number;
  winRate: number;
  top4Rate: number;
  pickRate: number;
  tier: TierGrade;
}

export interface LiveChampionStat extends RankedMetrics {
  id: string;
  name: string;
  cost: number;
  unlockable: boolean;
  plannerCode?: string;
  role?: string;
  traits: string[];
  recommendItems: string[];
  imageUrl: string;
}

export interface LiveItemStat extends RankedMetrics {
  id: string;
  name: string;
  desc: string;
  imageUrl: string;
}

export interface LiveTraitStat extends RankedMetrics {
  id: string;
  traitId: string;
  name: string;
  tierLevel: number;
}

export interface LiveAugmentStat {
  id: string;
  name: string;
  desc: string;
  rarity: number;
  rarityLabel: string;
  isRound21: boolean;
  imageUrl: string;
  editorialTier: string | null;
}

export interface CompBuildUnit {
  championId: string;
  championName: string;
  cost: number;
  roleLabel: string;
  itemIds: string[];
  items: string[];
  avgPlace: number;
}

export interface CompSupportUnit {
  championId: string;
  name: string;
  cost: number;
  unlockable: boolean;
}

export interface CompHowToPlay {
  early: string;
  spike: string;
  late: string;
  missed: string;
}

export interface LiveCompStat extends RankedMetrics {
  id: string;
  name: string;
  levelling: string;
  teamCode: string;
  activationLevel: number;
  maxViableLevel: number;
  activationLabel: string;
  activationStage: string;
  howToPlay: CompHowToPlay;
  keyComponents: string[];
  units: string[];
  unitNames: string[];
  builds: CompBuildUnit[];
  supportUnits: CompSupportUnit[];
  strategy?: CompStrategy;
}

export interface LiveStatsBundle {
  set: number;
  patch: string;
  updatedAt: string;
  totalBoardsAnalyzed: number;
  sources: {
    rankedStats: string;
    zhTwMetadata: string;
    teamPlannerCodes?: string;
    augmentStatsNote: string;
  };
  teamPlannerCodes?: Record<string, string>;
  champions: Record<string, LiveChampionStat>;
  items: Record<string, LiveItemStat>;
  traits: Record<string, LiveTraitStat>;
  augments: Record<string, LiveAugmentStat>;
  liveComps: LiveCompStat[];
}

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectedShopSlot {
  slot: number;
  box: NormalizedBox;
  empty: boolean;
  championId: string | null;
  name: string | null;
  cost: number | null;
  confidence: number;
  tier: string | null;
  avgPlace: number | null;
  winRate: number | null;
  top4Rate: number | null;
  inPinnedComp: boolean;
  inTransitionPick?: boolean;
  upgradeHighlight?: 'pair' | 'upgrade' | null;
  unlockable: boolean;
}

export interface DetectedAugmentSlot {
  slot: number;
  box: NormalizedBox;
  augmentId: string | null;
  name: string | null;
  rarityLabel: string | null;
  editorialTier: string | null;
  desc: string | null;
  confidence: number;
}

export interface DetectedItemSlot {
  slot: number;
  itemId: string;
  name: string;
  category?: ItemCategory;
  confidence: number;
  tier: string | null;
  avgPlace: number | null;
  winRate: number | null;
  top4Rate: number | null;
  manualOverride?: boolean;
}

export interface DetectedLowConfidenceItemSlot {
  slot: number;
  status: 'unknown';
  category: ItemCategory | 'unknown';
  candidateItemId: string | null;
  candidateName: string | null;
  confidence: number;
  margin: number;
  reason: ItemFallbackReason;
}

export type ReadingSource = 'auto' | 'auto_recent' | 'manual' | 'inferred' | 'unverified';

export interface SourcedReading<T> {
  value: T | null;
  source: ReadingSource;
  observedAt?: number;
}

export interface MatchReadings {
  round: SourcedReading<string>;
  level: SourcedReading<number>;
  gold: SourcedReading<number>;
  hp: SourcedReading<number>;
}

export interface DetectedTelemetry {
  round: string | null;
  stageNum: number | null;
  level: number | null;
  gold: number | null;
  roundConfidence: number;
  levelConfidence: number;
  goldConfidence: number;
  hp?: number | null;
}

export interface DetectedTraitSlot {
  slot: number;
  box: NormalizedBox;
  traitId: string;
  name: string;
  count: number | null;
  confidence: number;
}

export interface DetectedBenchSlot {
  slot: number;
  occupied: boolean;
  starLevel: 1 | 2 | 3 | null;
  confidence: number;
}

export interface LiveDetectionFrame {
  captureMode?: 'window' | 'screen';
  hudViewport?: NormalizedBox | null;
  timestamp: number;
  sourceName: string;
  tftWindowFound: boolean;
  scanDurationMs: number;
  shop: DetectedShopSlot[];
  augmentModalActive: boolean;
  augments: DetectedAugmentSlot[];
  items: DetectedItemSlot[];
  lowConfidenceItems?: DetectedLowConfidenceItemSlot[];
  telemetry?: DetectedTelemetry;
  activeTraits?: DetectedTraitSlot[];
  traitPanelVisible?: boolean;
  hiddenTraitCount?: number;
  benchSlots?: DetectedBenchSlot[];
  benchBarVisible?: boolean;
  rosterHistory?: LiveDetectionFrame[];
  rosterSync?: unknown;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  imageDataUrl?: string;
}

export interface ChatMessage extends ChatTurn {
  id: string;
  timestamp: string;
  meta?: string;
}

export interface OverlayHotkeyCaptureEvent {
  imageDataUrl: string;
  sourceName: string;
  mode: 'chat' | 'comp_direction';
  autoSend: boolean;
}

export interface AskCoachPayload {
  messages: ChatTurn[];
  stageContext?: string;
  selectedComponents?: string[];
  detectedSummary?: string;
  pinnedCompSummary?: string;
  ragContext?: string;
  mode?: 'chat' | 'comp_direction' | 'roster_sync';
}

export interface DataPackUpdatedEvent {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  packStatus: DataPackStatus;
}

export interface AppBuildInfo {
  appVersion: string;
  gitSha: string;
  builtAt: string;
  repo: string;
  releaseTag: string;
  exeName: string;
  isPortableExe: boolean;
  portableExePath: string | null;
}

export interface RemoteAppReleaseMeta {
  appVersion: string;
  gitSha: string;
  builtAt: string;
  exeName: string;
  sizeBytes: number;
  sha256?: string;
  releaseUrl: string;
  downloadUrl: string;
}

export interface AppUpdateCheckResult {
  status: 'update_available' | 'up_to_date' | 'error';
  message: string;
  local: AppBuildInfo;
  remote?: RemoteAppReleaseMeta;
}

export interface AppUpdateDownloadProgress {
  percent: number;
  downloadedMB: number;
  totalMB: number;
}

export interface AppUpdateApplyResult {
  status: 'restarting' | 'downloaded' | 'error';
  message: string;
  savedPath?: string;
}

export interface BugReportUiSnapshot {
  activeTab: string;
  stageNum: number | null;
  currentRound: string | null;
  currentLevel: number | null;
  currentGold: number | null;
  currentHp: number | null;
  benchUnitIds: string[];
  readings: MatchReadings;
  goldPr?: number;
  goldVerdict?: string;
  selectedComponentIds: string[];
  boardUnitIds: string[];
  poolUnitIds: string[];
  specialState?: import('./lib/matchSpecials').MatchSpecialState;
  unknownBenchCount?: number;
  boardSource?: ReadingSource;
  benchSource?: ReadingSource;
  inferredBoard?: import('./lib/boardInferenceEngine').BoardInferenceResult | null;
  benchSlots?: DetectedBenchSlot[];
  pinnedCompId: string | null;
  topBranchesSummary?: Array<{
    id: string;
    name: string;
    tier: string;
    activationLevel: number;
    totalScore: number;
    transitionScore: number;
    endgameScore: number;
    transitionUnits: string[];
  }>;
  nextPicksSummary?: Array<{
    championId: string;
    name: string;
    score: number;
    pickTag: string;
    rollHitPct: number;
    inShopNow: boolean;
  }>;
  note?: string;
  category?: string;
}

export interface BugReportResult {
  id: string;
  timestamp: string;
  reportDir: string;
  screenshotPaths: string[];
  reportJsonPath: string;
  summaryPath: string;
  message: string;
}

export interface HudShopScores {
  timestamp: number;
  slots: Array<{ slot: number; championId: string; score: number }>;
}

export interface TftOverlayApi {
  getS19Data: () => Promise<S19DataBundle>;
  getLiveStats: () => Promise<LiveStatsBundle>;
  refreshLiveStats: () => Promise<LiveStatsBundle>;
  getDataPackStatus: () => Promise<DataPackStatus>;
  checkDataPackUpdate: (force?: boolean) => Promise<DataPackUpdateResult>;
  getAppBuildInfo: () => Promise<AppBuildInfo>;
  checkAppUpdate: () => Promise<AppUpdateCheckResult>;
  downloadAndApplyAppUpdate: () => Promise<AppUpdateApplyResult>;
  openReleasePage: () => Promise<boolean>;
  createBugReport: (uiState: BugReportUiSnapshot) => Promise<BugReportResult>;
  tagBugReport: (reportDir: string, category: string, note?: string) => Promise<boolean>;
  openBugReportsFolder: (specificDir?: string) => Promise<string>;
  getConfig: () => Promise<OverlayConfig>;
  saveConfig: (partial: Partial<OverlayConfig>) => Promise<OverlayConfig>;
  getLastDetection: () => Promise<LiveDetectionFrame | null>;
  runScanOnce: () => Promise<LiveDetectionFrame | null>;
  setAutoScan: (enabled: boolean) => Promise<OverlayConfig>;
  setShowHud: (visible: boolean) => Promise<OverlayConfig>;
  setPinnedComp: (compId: string | null) => Promise<OverlayConfig>;
  setTransitionUnits: (unitIds: string[], allowHighlights?: boolean, pinnedCompId?: string | null) => Promise<boolean>;
  updateCalibration: (cal: Partial<HudCalibration>) => Promise<OverlayConfig>;
  captureCalibration?: (mode?: 'window' | 'screen') => Promise<CalibrationCapture>;
  setHudShopScores?: (scores: HudShopScores) => Promise<void>;
  onHudShopScores?: (callback: (scores: HudShopScores) => void) => () => void;
  testConnection: () => Promise<string>;
  askCoach: (payload: AskCoachPayload) => Promise<string>;
  transcribeAudio: (payload: { audioBase64: string; mimeType: string }) => Promise<string>;
  captureScreen: () => Promise<{ imageDataUrl: string; sourceName: string }>;
  setClickThrough: (enabled: boolean) => Promise<boolean>;
  setOpacity: (opacity: number) => Promise<number>;
  setCompactMode: (compact: boolean) => Promise<boolean>;
  hideWindow: () => Promise<void>;
  quitApp: () => Promise<void>;
  copyText: (text: string) => Promise<boolean>;
  onCompactModeChanged?: (cb: (compact: boolean) => void) => () => void;
  onClickThroughChanged: (cb: (enabled: boolean) => void) => () => void;
  onHotkeyCapture: (cb: (payload: OverlayHotkeyCaptureEvent) => void) => () => void;
  onHotkeyBugReport: (cb: () => void) => () => void;
  onLiveDetection: (cb: (frame: LiveDetectionFrame | null) => void) => () => void;
  onLiveStatsUpdated: (cb: (stats: LiveStatsBundle) => void) => () => void;
  onConfigChanged: (cb: (cfg: OverlayConfig) => void) => () => void;
  onDataPackUpdated: (cb: (payload: DataPackUpdatedEvent) => void) => () => void;
  onAppUpdateChecked: (cb: (result: AppUpdateCheckResult) => void) => () => void;
  onAppUpdateProgress: (cb: (progress: AppUpdateDownloadProgress) => void) => () => void;
}

export interface AndroidNativeBridge {
  invoke: (reqId: string, method: string, argsJson: string) => void;
  setFocusable?: (focusable: boolean) => void;
}

declare global {
  interface Window {
    tftOverlay?: TftOverlayApi;
    tftAndroid?: AndroidNativeBridge;
    __tftAndroidResolve?: (reqId: string, ok: boolean, payloadJson: string) => void;
    __tftAndroidEvent?: (channel: string, payloadJson: string) => void;
  }
}
