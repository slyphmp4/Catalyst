// @vitest-environment node
import { describe, expect, test } from "vitest";
import { planFabricDependencies, type DependencyVersion, type DependencyReference } from "../../../main/lib/modrinth-dependency-resolver";
const req = (project_id: string, version_id?: string): DependencyReference => ({ project_id, version_id, dependency_type: "required" });
const v = (project_id: string, id: string, dependencies: DependencyReference[] = [], version_type: DependencyVersion["version_type"] = "release"): DependencyVersion =>
  ({ project_id, id, dependencies, version_type, loaders: ["fabric"], game_versions: ["26.4"] });
function source(versions: DependencyVersion[], clientOnly: string[] = []) {
  return {
    list: async (project: string) => versions.filter(x => x.project_id === project),
    exact: async (id: string) => { const result = versions.find(x => x.id === id); if (!result) throw new Error("missing"); return result; },
    serverAllowed: async (id: string) => !clientOnly.includes(id),
  };
}
describe("Fabric dependency preflight", () => {
  test("orders transitive dependencies once, prefers stable and preserves existing versions", async () => {
    const root = v("A", "A1", [req("B"), req("C"), { project_id: "D", dependency_type: "optional" }, { project_id: "E", dependency_type: "embedded" }]);
    const b = v("B", "B1", [req("C")]);
    const c = v("C", "C1");
    const plan = await planFabricDependencies({ projectId: "A", version: root }, [{ projectId: "C", versionId: "C1" }], "26.4", source([root, v("B", "B2", [], "beta"), b, c]));
    expect(plan.map(p => [p.projectId, p.version.id, p.action])).toEqual([["C","C1","keep"],["B","B1","install"],["A","A1","install"]]);
  });
  test("handles version-only dependencies and rejects inconsistent constraints", async () => {
    const b = v("B","B1");
    const root = v("A","A1",[{ version_id: "B1", dependency_type: "required" }]);
    expect((await planFabricDependencies({projectId:"A",version:root},[],"26.4",source([root,b])))[0].projectId).toBe("B");
    const conflict = v("A","A2",[req("B","B1"),req("B","B2")]);
    await expect(planFabricDependencies({projectId:"A",version:conflict},[],"26.4",source([b,v("B","B2")]))).rejects.toThrow("Conflicting");
    await expect(planFabricDependencies({projectId:"A",version:root},[{projectId:"B",versionId:"B2"}],"26.4",source([b,v("B","B2")]))).rejects.toThrow("Installed dependency");
  });
  test("rejects cycles and client-only or wrong-game mods", async () => {
    const a = v("A","A1",[req("B")]), b = v("B","B1",[req("A")]);
    await expect(planFabricDependencies({projectId:"A",version:a},[],"26.4",source([a,b]))).rejects.toThrow("Circular");
    await expect(planFabricDependencies({projectId:"A",version:a},[],"26.4",source([a,b],["B"]))).rejects.toThrow("servers");
    await expect(planFabricDependencies({projectId:"A",version:a},[],"1.21.1",source([a,b]))).rejects.toThrow("Incompatible");
  });
  test("checks reverse incompatible and required constraints from installed mods", async () => {
    const a = v("A","A2");
    const installed = [{projectId:"B",versionId:"B1"},{projectId:"A",versionId:"A1"}];
    const b = v("B","B1",[{project_id:"A",version_id:"A2",dependency_type:"incompatible"}]);
    await expect(planFabricDependencies({projectId:"A",version:a},installed,"26.4",source([a,b]))).rejects.toThrow("Incompatible mods");
    await expect(planFabricDependencies({projectId:"A",version:a},installed,"26.4",source([a,v("B","B1",[req("A","A1")]),v("A","A1")]))).rejects.toThrow("Unsatisfied");
  });
});
