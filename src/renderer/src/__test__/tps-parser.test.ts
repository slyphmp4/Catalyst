import { expect,test } from "vitest";
import { createTpsParser,supportsTickQuery } from "../../../main/lib/tps-parser";
test("handles single and multiline TPS including spark and colors",()=>{
 const parse=createTpsParser();
 expect(parse("[06:47:19 INFO]: TPS from last 1m, 5m, 15m: *20.0, 19.9, 20.0",1000)).toEqual({value:20,source:"measured"});
 expect(parse("[06:47:19 INFO]: [⚡] TPS from last 5s, 10s, 1m, 5m, 15m:",2000)).toBeNull();
 expect(parse("[06:47:19 INFO]: [⚡] §a19.5, 19.6, 19.7, 19.8, 19.9",2001)).toEqual({value:19.5,source:"measured"});
});
test("estimates tick rate from actual MSPT, never substitutes target for measurement",()=>{
 const parse=createTpsParser();
 expect(parse("[06:47:19 INFO]: Target tick rate: 20.0 per second.",1000)).toBeNull();
 expect(parse("Average time per tick: 100.0ms (Target: 50.0ms)",1001)).toEqual({value:10,source:"estimated"});
 expect(supportsTickQuery("26.4")).toBe(true);
 expect(supportsTickQuery("1.20.2")).toBe(false);
});

test("recognizes modern Fabric/Minecraft system feedback and independent target duration",()=>{
 const parse=createTpsParser();
 expect(parse("[Server thread/INFO] (Minecraft) System chat: Target tick rate: 20.0 per second.",1000)).toBeNull();
 expect(parse("[Server thread/INFO] (Minecraft) System chat: Average time per tick: 83.3ms (Target: 50.0ms)",1001)?.value).toBeCloseTo(12.0048);
 expect(parse("[07:00:00 INFO]: System chat: Average time per tick: 2,5 ms (Target: 50,0 ms)",2000)).toEqual({value:20,source:"estimated"});
 expect(parse("[Server thread/INFO]: <Player> Average time per tick: 2ms (Target: 50ms)",3000)).toBeNull();
 expect(parse("[Server thread/INFO]: System chat: Target tick rate: 20.0 per second.\nAverage time per tick: 100ms (Target: 50ms)",4000)).toEqual({value:10,source:"estimated"});
});
test("does not report target as measured TPS or report a frozen/sprinting tick estimate",()=>{
 const parse=createTpsParser();
 expect(parse("The game is frozen",1000)).toBeNull();
 expect(parse("Average time per tick: 5ms (Target: 50ms)",1001)).toBeNull();
 expect(parse("The game is running normally",2000)).toBeNull();
 expect(parse("Average time per tick: 5ms (Target: 50ms)",2001)).toEqual({value:20,source:"estimated"});
 expect(parse("Average time per tick: 2ms (Target: 0ms)",2002)).toBeNull();
});
