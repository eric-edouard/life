import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("Gemini voice splits PCM and waits for stdout drain without dropping or repeating samples", async () => {
  const server = resolve(
    import.meta.dir,
    "../../../../examples/plugins/gemini-voice/server.ts"
  );
  const proc = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
 const output=process.stdout;
 const write=output.write.bind(output);
 let waiting=false;
 output.write=(line)=>{
 if(waiting)process.exit(2);
 if(line.includes("voice.audio") && JSON.parse(line).params.pcm.length>256*1024)process.exit(4);
 write(line);
 waiting=true;
 setTimeout(()=>{waiting=false;output.emit("drain")},10);
 return false;
 };
 globalThis.WebSocket=class {
 constructor(){setTimeout(()=>this.onopen(),0)}
 close(){}
 send(line){
 const {setup}=JSON.parse(line);
 if(setup && "outputAudioTranscription" in setup)process.exit(3);
 const data=Buffer.alloc(192*1024+2,9).toString("base64");
 this.onmessage({data:JSON.stringify(setup?{setupComplete:{}}:{serverContent:{modelTurn:{parts:[{inlineData:{data}}]},turnComplete:true}})});
 }
 };
 await import(${JSON.stringify(server)});
 `,
    ],
    {
      env: { GEMINI_API_KEY: "fake" },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    }
  );
  await proc.stdin.write(
    '{"id":1,"method":"voice.speak","params":{"callId":1,"words":"short"}}\n'
  );
  const reader = proc.stdout.getReader();
  let text = "";
  try {
    while (!text.includes('"result":null')) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    await proc.stdin.end();
    expect(await proc.exited).toBe(0);
    const frames = text
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line));
    expect(frames).toEqual([
      ...[192 * 1024, 2].map((n) => ({
        jsonrpc: "2.0",
        method: "voice.audio",
        params: { callId: 1, pcm: Buffer.alloc(n, 9).toString("base64") },
      })),
      { jsonrpc: "2.0", id: 1, result: null },
    ]);
  } finally {
    proc.kill();
  }
});
