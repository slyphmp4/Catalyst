// @vitest-environment node
import AdmZip from "adm-zip";
import { expect,test } from "vitest";
import { inspectLoaderLibraries,verifyFabricGraph,parseFabricMetadata } from "../../../main/lib/fabric-mod-compatibility";
function jar(id:string,version:string,nested?:Buffer) {
 const z=new AdmZip();
 z.addFile("fabric.mod.json",Buffer.from(JSON.stringify({schemaVersion:1,id,version,...(nested?{jars:[{file:"META-INF/jars/mixinextras.jar"}]}:{})})));
 if(nested)z.addFile("META-INF/jars/mixinextras.jar",nested);
 return z.toBuffer();
}
test("uses the actual embedded MixinExtras version instead of treating it as missing",async()=>{
 const runtime={minecraft:"26.4",fabricloader:"0.20.1"};
 const lithium={origin:"lithium.jar",metadata:parseFabricMetadata({schemaVersion:1,id:"lithium",version:"0.27.0",depends:{mixinextras:">=0.5.5"}})};
 const good=await inspectLoaderLibraries(jar("fabricloader","0.20.1",jar("mixinextras","0.5.5")),"0.20.1");
 expect(verifyFabricGraph([...good,lithium],runtime)).toEqual([]);
 const old=await inspectLoaderLibraries(jar("fabricloader","0.20.1",jar("mixinextras","0.5.0")),"0.20.1");
 expect(()=>verifyFabricGraph([...old,lithium],runtime)).toThrow("mixinextras");
});
