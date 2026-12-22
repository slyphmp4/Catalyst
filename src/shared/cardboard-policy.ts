import type { ModrinthProjectType } from "./types";

export const cardboardLoaders = {
  mod: ["fabric"],
  plugin: ["paper", "spigot", "bukkit"],
} as const;

export function supportsCardboardTarget(type: ModrinthProjectType, loaders: unknown) {
  return Array.isArray(loaders) && cardboardLoaders[type].some(loader => loaders.includes(loader));
}

export function cardboardTarget(type: ModrinthProjectType, gameVersion: string) {
  if (type !== "plugin" && type !== "mod") throw new Error("Invalid Cardboard content type");
  return { projectType: type, loader: type === "mod" ? "fabric" : "cardboard", gameVersion };
}
