import {
  defaultCredentialManager,
  defaultRegistry,
  getModelEffortInfo,
  ModelCatalog,
} from "@rylow/ai";
import type { Settings } from "@rylow/protocol";
import { shortName } from "../connect-core.js";
import { hostedProviders } from "../model-picker.js";
import type { InteractiveState } from "../types.js";
import {
  DEEPGRAM_CREDENTIAL_ID,
  deepgramKeyState,
  removeDeepgramKey,
  saveDeepgramKey,
} from "../voice/credentials.js";
import { type KeyState, setEffortLevels, setKeyProviders } from "./registry.js";
import { SettingsService } from "./service.js";
import { SettingsView } from "./view.js";

export interface SettingsDeps {
  state: InteractiveState;
  /** The live settings object of the runtime; changes are written into it. */
  settings: Settings;
  workspaceRoot: string;
  rylowHome: string;
  /** Runs a slash command and returns the first line of what it says. */
  runCommand: (input: string) => Promise<string | undefined>;
  openFile: (file: string) => Promise<string | undefined>;
  readText: (title: string, placeholder?: string) => Promise<string | null>;
  /** One line typed with the characters hidden. */
  readSecret: (title: string) => Promise<string | null>;
  invalidate: () => void;
}

/** What the option list needs from the model catalog and the provider registry. */
function installLookups(): void {
  setKeyProviders(() =>
    hostedProviders(defaultRegistry).map((p) => ({ id: p.id, label: shortName(p) })),
  );
  let catalog: ModelCatalog | undefined;
  setEffortLevels((model) => {
    if (!model) return [];
    catalog ??= new ModelCatalog({ registry: defaultRegistry, loadCache: true });
    const info = getModelEffortInfo(catalog.getModel(model));
    return info.supported ? info.supportedLevels : [];
  });
}

/** The service used by the /settings view and by the update_settings tool. */
export function createSettingsService(deps: SettingsDeps): SettingsService {
  installLookups();
  return new SettingsService(
    { settings: deps.settings, state: deps.state, workspaceRoot: deps.workspaceRoot },
    { rylowHome: deps.rylowHome },
  );
}

/** Where every provider's key comes from, without ever reading a key value into the view. */
async function keyStatuses(state: InteractiveState): Promise<Map<string, KeyState>> {
  const ids = hostedProviders(defaultRegistry).map((p) => p.id);
  const out = new Map<string, KeyState>();
  const list = await defaultCredentialManager.getStatus(ids);
  for (const s of list) {
    out.set(s.providerId, s.hasCredential ? (s.source === "env" ? "env" : "connected") : "not set");
  }
  out.set(DEEPGRAM_CREDENTIAL_ID, await deepgramKeyState());
  // The voice rows read these too: a fresh look at the microphone and the models.
  await state.voiceController?.refreshStatus();
  return out;
}

/** Builds the full-screen view; the caller stores it in state and draws it. */
export function createSettingsView(
  service: SettingsService,
  deps: SettingsDeps,
  onClose: () => void,
): SettingsView {
  return new SettingsView({
    service,
    readText: deps.readText,
    runCommand: deps.runCommand,
    openFile: deps.openFile,
    keyStatuses: () => keyStatuses(deps.state),
    voice: {
      readSecret: deps.readSecret,
      saveKey: saveDeepgramKey,
      removeKey: removeDeepgramKey,
      download: () =>
        deps.state.voiceController?.downloadModels() ?? Promise.resolve("Voice is not available."),
      removeModels: () =>
        deps.state.voiceController?.removeModels() ?? Promise.resolve("Voice is not available."),
    },
    onClose,
    invalidate: deps.invalidate,
  });
}
