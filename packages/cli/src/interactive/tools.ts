// The registry builder lives in runtime/ so interactive and headless modes share it.
export {
  createDefaultToolRegistry,
  type DefaultToolRegistryOptions,
} from "../runtime/tools.js";
