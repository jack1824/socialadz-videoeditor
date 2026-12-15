// node --test orchestrator/policy.test.mjs
// Job permission policy (T02): quote-aware shell parsing, read-only helpers, python -c guard, PreToolUse hook.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseShell, bashVerdict, toolVerdict, checkPythonCode, makePolicy } from "./policy.mjs";

// A throwaway repo layout: <root>/tools, <root>/styles, <root>/workspace/jobs/<gym job> (+ another job).
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "sf-policy-"));
const JOB_ID = "20261214-230417-1b37";
const JOB = path.join(ROOT, "workspace", "jobs", JOB_ID);
const OTHER = path.join(ROOT, "workspace", "jobs", "zz-test-other");
const STYLES = path.join(ROOT, "styles");
for (const d of [path.join(ROOT, "tools"), path.join(JOB, "work", "scripts"), OTHER, STYLES]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const opts = (cwd = ROOT) => ({ cwd, root: ROOT, stylesDir: STYLES });
const verdict = (cmd, cwd = ROOT) => bashVerdict(cmd, JOB, opts(cwd));
const allowed = (cmd, cwd) => assert.equal(verdict(cmd, cwd), null, `should be allowed: ${cmd}`);
const denied = (cmd, re, cwd) => {
  const v = verdict(cmd, cwd);
  assert.ok(v, `should be denied: ${cmd}`);
  if (re) assert.match(v, re, cmd);
  assert.ok(!v.includes("\n"), "denial is one line");
};

// The job-local script the gym plan stage wrote (case 3 runs it). Copied verbatim from the job.
const MAKE_MANUAL_LUT = "\"\"\"Manual 'cool steel / warm rim' LUT (no reference available). Usage: make_manual_lut.py <out.cube>\"\"\"\nimport sys\nimport numpy as np\n\nN = 33\ng = np.linspace(0, 1, N)\nlines = ['TITLE \"steel_teal_warm_rim\"', 'LUT_3D_SIZE 33', 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0']\n\n\ndef curve(x):\n    x = np.clip(x, 0, 1) ** 0.85                          # lift mids: phone footage is dark\n    s = x + 0.35 * (x - 0.5) * (1 - np.abs(2 * x - 1))    # S-curve contrast\n    return 0.025 + 0.955 * np.clip(s, 0, 1)               # crushed-but-not-clipped blacks, soft top\n\n\nfor b in g:\n    for gg in g:\n        for r in g:\n            c = np.array([r, gg, b])\n            Y = 0.2126 * r + 0.7152 * gg + 0.0722 * b\n            c = Y + (c - Y) * 0.78                        # pull saturation toward steel\n            Yc = curve(Y)\n            c = c - Y + Yc\n            sh, hi = (1 - Yc) ** 2, Yc ** 2\n            c = c + sh * np.array([-0.035, 0.005, 0.045]) + hi * np.array([0.045, 0.012, -0.035])\n            lines.append('%.6f %.6f %.6f' % tuple(np.clip(c, 0, 1)))\nopen(sys.argv[1], 'w').write('\\n'.join(lines) + '\\n')\nprint('wrote', sys.argv[1])\n";

// The 17 Bash commands denied in the gym job (evals/cases/gym-01/logs/events.jsonl: the Bash `tool` event before each
// `denied` event). `detail` there is cut at 220 characters, so the full commands come from the session transcripts.
// {ROOT} = the repo root. cwd "job": the agent had cd'ed into the job folder (its paths are job-relative).
const GYM_DENIALS = [
 {
  "n": 1,
  "cwd": "job",
  "expect": "allow",
  "old": "command 'for' is not allowed.",
  "cmd": "cat job.json && ls -la input analysis analysis/footage && cat analysis/footage/footage_index.json && for f in analysis/footage/*transcript*.json; do echo $f; head -c 1500 $f; echo; done"
 },
 {
  "n": 2,
  "cwd": "job",
  "expect": "allow",
  "old": "command 'import' is not allowed.",
  "cmd": "{ROOT}/.venv/bin/python -I -c \"\nimport numpy as np\nN=33\ng=np.linspace(0,1,N)\nlines=['TITLE \\\"steel_teal_warm_rim\\\"','LUT_3D_SIZE 33','DOMAIN_MIN 0 0 0','DOMAIN_MAX 1 1 1']\ndef curve(x):\n    x=np.clip(x,0,1)**0.85            # lift mids for dark phone footage\n    s=x+0.35*(x-0.5)*(1-np.abs(2*x-1)) # S-curve contrast\n    s=0.025+0.955*np.clip(s,0,1)      # crushed-but-not-clipped blacks / soft highlight roll\n    return s\nfor b in g:\n  for gg in g:\n    for r in g:\n      c=np.array([r,gg,b])\n      Y=0.2126*r+0.7152*gg+0.0722*b\n      c=Y+(c-Y)*0.78                 # desaturate toward steel\n      Yc=curve(Y); c=c-Y+Yc\n      sh=(1-Yc)**2; hi=Yc**2\n      c=c+sh*np.array([-0.035,0.005,0.045])+hi*np.array([0.045,0.012,-0.035])\n      c=np.clip(c,0,1)\n      lines.append('%.6f %.6f %.6f'%tuple(c))\nopen('analysis/grade.cube','w').write('\\n'.join(lines)+'\\n')\nprint('ok')\n\" && mkdir -p analysis && ffmpeg -v error -y -ss 2 -i input/b.mp4 -frames:v 1 work/plan_probe/f1.png && ffmpeg -v error -y -ss 2 -i input/e.mp4 -frames:v 1 work/plan_probe/f2.png && ffmpeg -v error -y -i work/plan_probe/f1.png -i work/plan_probe/f2.png -filter_complex \"[0]split[a][b];[b]lut3d=file=analysis/grade.cube,eq=contrast=1.06,vignette=PI/5,noise=alls=8:allf=t[bg];[1]split[c][d];[d]lut3d=file=analysis/grade.cube,eq=contrast=1.06,vignette=PI/5,noise=alls=8:allf=t[dg];[a][bg][c][dg]hstack=4\" analysis/grade_preview.jpg && echo done"
 },
 {
  "n": 3,
  "cwd": "job",
  "expect": "allow",
  "old": "python may only run tools/*.py, `-c` one-liners, or -m json.tool / yt_dlp",
  "cmd": "{ROOT}/.venv/bin/python -I work/scripts/make_manual_lut.py analysis/grade.cube && ffmpeg -v error -y -ss 2 -i input/b.mp4 -frames:v 1 work/plan_probe/f1.png && ffmpeg -v error -y -ss 2 -i input/e.mp4 -frames:v 1 work/plan_probe/f2.png && ffmpeg -v error -y -i work/plan_probe/f1.png -i work/plan_probe/f2.png -filter_complex \"[0]split[a][b];[b]lut3d=file=analysis/grade.cube,eq=contrast=1.06,vignette=PI/5,noise=alls=8:allf=t[bg];[1]split[c][d];[d]lut3d=file=analysis/grade.cube,eq=contrast=1.06,vignette=PI/5,noise=alls=8:allf=t[dg];[a][bg][c][dg]hstack=4\" analysis/grade_preview.jpg && echo done"
 },
 {
  "n": 4,
  "cwd": "job",
  "expect": "deny",
  "old": "deleting files is not allowed; write new files instead (e.g. *_v2) or overwrite with the t",
  "cmd": "{ROOT}/.venv/bin/python -I -c \"import numpy as np; g=np.linspace(0,1,33); B,G,R=np.meshgrid(g,g,g,indexing='ij'); C=np.stack([R,G,B],-1).reshape(-1,3); Y=(C@np.array([0.2126,0.7152,0.0722]))[:,None]; C=Y+(C-Y)*0.78; x=Y**0.85; s=x+0.35*(x-0.5)*(1-np.abs(2*x-1)); Yc=0.025+0.955*np.clip(s,0,1); C=C-Y+Yc; C=C+(1-Yc)**2*np.array([-0.035,0.005,0.045])+Yc**2*np.array([0.045,0.012,-0.035]); C=np.clip(C,0,1); open('analysis/grade.cube','w').write('TITLE \\\"steel_teal_warm_rim\\\"\\nLUT_3D_SIZE 33\\nDOMAIN_MIN 0.0 0.0 0.0\\nDOMAIN_MAX 1.0 1.0 1.0\\n'+'\\n'.join('%.6f %.6f %.6f'%tuple(r) for r in C)+'\\n'); print(C.shape)\" && rm -r work/scripts && ffmpeg -v error -y -ss 2 -i input/b.mp4 -frames:v 1 work/plan_probe/f1.png && ffmpeg -v error -y -ss 2 -i input/e.mp4 -frames:v 1 work/plan_probe/f2.png && ffmpeg -v error -y -i work/plan_probe/f1.png -i work/plan_probe/f2.png -filter_complex \"[0]split[a][b];[b]lut3d=file=analysis/grade.cube,eq=contrast=1.06,vignette=PI/5,noise=alls=8:allf=t[bg];[1]split[c][d];[d]lut3d=file=analysis/grade.cube,eq=contrast=1.06,vignette=PI/5,noise=alls=8:allf=t[dg];[a][bg][c][dg]hstack=4\" analysis/grade_preview.jpg && echo done"
 },
 {
  "n": 5,
  "cwd": "job",
  "expect": "allow",
  "old": "command '5,noise=alls=8:allf=t[bg]' is not allowed.",
  "cmd": "head -5 analysis/grade.cube && wc -l analysis/grade.cube && ffmpeg -v error -y -ss 2 -i input/b.mp4 -frames:v 1 work/plan_probe/f1.png && ffmpeg -v error -y -ss 2 -i input/e.mp4 -frames:v 1 work/plan_probe/f2.png && ffmpeg -v error -y -i work/plan_probe/f1.png -i work/plan_probe/f2.png -filter_complex \"[0]split[a][b];[b]lut3d=file=analysis/grade.cube,eq=contrast=1.06,vignette=PI/5,noise=alls=8:allf=t[bg];[1]split[c][d];[d]lut3d=file=analysis/grade.cube,eq=contrast=1.06,vignette=PI/5,noise=alls=8:allf=t[dg];[a][bg][c][dg]hstack=4\" analysis/grade_preview.jpg && echo done"
 },
 {
  "n": 6,
  "cwd": "job",
  "expect": "allow",
  "old": "command 'g=np.linspace(0,1,33)' is not allowed.",
  "cmd": "{ROOT}/.venv/bin/python -I -c \"import numpy as np; g=np.linspace(0,1,33); B,G,R=np.meshgrid(g,g,g,indexing='ij'); C=np.stack([R,G,B],-1).reshape(-1,3); Y=(C@np.array([0.2126,0.7152,0.0722]))[:,None]; C=Y+(C-Y)*0.78; x=Y**0.85; s=x+0.35*(x-0.5)*(1-np.abs(2*x-1)); Yc=0.025+0.955*np.clip(s,0,1); C=C-Y+Yc; C=C+(1-Yc)**2*np.array([-0.035,0.005,0.045])+Yc**2*np.array([0.045,0.012,-0.035]); C=np.clip(C,0,1); open('analysis/grade.cube','w').write('TITLE \\\"steel_teal_warm_rim\\\"\\nLUT_3D_SIZE 33\\nDOMAIN_MIN 0.0 0.0 0.0\\nDOMAIN_MAX 1.0 1.0 1.0\\n'+'\\n'.join('%.6f %.6f %.6f'%tuple(r) for r in C)+'\\n'); print(C.shape)\""
 },
 {
  "n": 7,
  "cwd": "root",
  "expect": "allow",
  "old": "command 'grep' is not allowed.",
  "cmd": "cd {ROOT} && cat workspace/jobs/20261214-230417-1b37/work/timeline.json | head -60; .venv/bin/python tools/make_sfx.py --help; grep -n \"sfx\\|music\\|clip_audio\\|fade_out\" tools/render_edl.py | head -60"
 },
 {
  "n": 8,
  "cwd": "root",
  "expect": "allow",
  "old": "command 'import' is not allowed.",
  "cmd": "cd {ROOT} && cat tools/make_sfx.py; .venv/bin/python -c \"\nimport re\ns=open('tools/render_edl.py').read().split('\\n')\nfor i,l in enumerate(s):\n    if re.search(r'sfx|fade_out|clip_audio_gain|amix|alimiter|loudnorm',l): print(i+1,l)\n\""
 },
 {
  "n": 9,
  "cwd": "root",
  "expect": "allow",
  "old": "command '[0][h]amix=inputs=2:normalize=0,afade=t=in:st=0:d=0.04,afade=t=out:st=0.3:d=3.3:c",
  "cmd": "cd {ROOT} && .venv/bin/python tools/make_sfx.py --out workspace/jobs/20261214-230417-1b37/work/sfx && cd workspace/jobs/20261214-230417-1b37/work/sfx && ffmpeg -y -v error -i impact.wav -af \"asetrate=28800,aresample=48000,lowpass=f=900,afade=t=out:st=0.6:d=0.9\" impact_low.wav && ffmpeg -y -v error -f lavfi -i \"sine=f=46:r=48000:d=3.6\" -f lavfi -i \"sine=f=92:r=48000:d=3.6\" -filter_complex \"[1]volume=0.25[h];[0][h]amix=inputs=2:normalize=0,afade=t=in:st=0:d=0.04,afade=t=out:st=0.3:d=3.3:curve=exp,volume=0.85,aformat=channel_layouts=stereo\" -ar 48000 -c:a pcm_s16le sub_tail.wav && for f in *.wav; do printf \"%s \" $f; ffprobe -v error -show_entries format=duration -of csv=p=0 $f; done"
 },
 {
  "n": 10,
  "cwd": "root",
  "expect": "allow",
  "old": "command 'for' is not allowed.",
  "cmd": "cd {ROOT}/workspace/jobs/20261214-230417-1b37/work/sfx && ffmpeg -y -v error -i impact.wav -af \"asetrate=28800,aresample=48000,lowpass=f=900,afade=t=out:st=0.6:d=0.9\" impact_low.wav && ffmpeg -y -v error -f lavfi -i \"aevalsrc=0.8*(sin(2*PI*46*t)+0.25*sin(2*PI*92*t))/1.25*min(1\\,t/0.04)*exp(-t*1.1):s=48000:d=3.6:c=stereo\" -c:a pcm_s16le sub_tail.wav && for f in *.wav; do printf \"%s \" $f; ffprobe -v error -show_entries format=duration -of csv=p=0 $f; done"
 },
 {
  "n": 11,
  "cwd": "job",
  "expect": "allow",
  "old": "command 'impact_low.wav\",\"start\":0.25,\"gain_db\":-10},' is not allowed.",
  "cmd": "cp plan/edit_plan.json work/edit_plan.before_sfx.json && jq -c '.sfx = [\n{\"src\":\"work/sfx/impact_low.wav\",\"start\":0.25,\"gain_db\":-10},\n{\"src\":\"work/sfx/riser.wav\",\"start\":4.034,\"gain_db\":-10},\n{\"src\":\"work/sfx/impact.wav\",\"start\":6.034,\"gain_db\":-3},\n{\"src\":\"work/sfx/whoosh_short.wav\",\"start\":6.284,\"gain_db\":-6},\n{\"src\":\"work/sfx/impact.wav\",\"start\":7.651,\"gain_db\":-8},\n{\"src\":\"work/sfx/click.wav\",\"start\":8.651,\"gain_db\":-7},\n{\"src\":\"work/sfx/whoosh_short.wav\",\"start\":9.668,\"gain_db\":-6},\n{\"src\":\"work/sfx/impact.wav\",\"start\":11.802,\"gain_db\":-3},\n{\"src\":\"work/sfx/whoosh_short.wav\",\"start\":12.802,\"gain_db\":-6},\n{\"src\":\"work/sfx/click.wav\",\"start\":13.402,\"gain_db\":-7},\n{\"src\":\"work/sfx/impact.wav\",\"start\":14.917,\"gain_db\":-8},\n{\"src\":\"work/sfx/riser.wav\",\"start\":15.851,\"gain_db\":-9},\n{\"src\":\"work/sfx/impact_low.wav\",\"start\":17.851,\"gain_db\":-2},\n{\"src\":\"work/sfx/swell_down.wav\",\"start\":18.05,\"gain_db\":-14},\n{\"src\":\"work/sfx/impact_low.wav\",\"start\":23.451,\"gain_db\":-6},\n{\"src\":\"work/sfx/impact_low.wav\",\"start\":26.751,\"gain_db\":-5},\n{\"src\":\"work/sfx/sub_tail.wav\",\"start\":26.751,\"gain_db\":-5}\n]' plan/edit_plan.json > work/plan_tmp.json && jq -c '.sfx|length' work/plan_tmp.json"
 },
 {
  "n": 12,
  "cwd": "root",
  "expect": "allow",
  "old": "command '.start]'' is not allowed.",
  "cmd": "cd {ROOT} && .venv/bin/python tools/render_edl.py --job workspace/jobs/20261214-230417-1b37 --stage assemble && jq -c '[.clips[]|.start]' workspace/jobs/20261214-230417-1b37/work/timeline.json"
 },
 {
  "n": 13,
  "cwd": "job",
  "expect": "allow",
  "old": "deleting files is not allowed; write new files instead (e.g. *_v2) or overwrite with the t",
  "cmd": "jq -c '.audio, (.sfx|length), (.clips|length)' plan/edit_plan.json && jq -c '.clips' work/timeline.json | head -c 300; echo; jq -S 'del(.sfx)' plan/edit_plan.json > work/a.json && jq -S 'del(.sfx)' work/edit_plan.before_sfx.json > work/b.json && cmp work/a.json work/b.json && echo SAME_EXCEPT_SFX"
 },
 {
  "n": 14,
  "cwd": "root",
  "expect": "allow",
  "old": "command '.start]'' is not allowed.",
  "cmd": "cd {ROOT} && .venv/bin/python tools/render_edl.py --job workspace/jobs/20261214-230417-1b37 --stage assemble && jq -c '.duration, [.clips[] | .start]' workspace/jobs/20261214-230417-1b37/work/timeline.json"
 },
 {
  "n": 15,
  "cwd": "job",
  "expect": "allow",
  "old": "command 'import' is not allowed.",
  "cmd": "ls -la plan plan/history work/stills | head -40; .venv/bin/python -c 1 2>/dev/null; ../../../.venv/bin/python -c \"\nimport json;p=json.load(open('plan/edit_plan.json'));c=p.get('clips') or p.get('timeline');print(len(c),len(p.get('sfx',[])));print(json.dumps(c[21:24],indent=0)[:1500])\""
 },
 {
  "n": 16,
  "cwd": "root",
  "expect": "allow",
  "old": "command 'grep' is not allowed.",
  "cmd": "cd workspace/jobs/20261214-230417-1b37 && ls -la output/ && ffprobe -v error -show_entries format=duration:stream=width,height,codec_type -of compact output/final.mp4 && ffmpeg -hide_banner -i output/final.mp4 -af ebur128=peak=true -f null - 2>&1 | grep -E \"I:|Peak:\" | tail -2"
 },
 {
  "n": 17,
  "cwd": "root",
  "expect": "allow",
  "old": "command '20261214-230417-1b37' is not allowed.",
  "cmd": "J=workspace/jobs/20261214-230417-1b37 && cat $J/job.json && ls -R $J | head -80 && .venv/bin/python tools/qc.py --job $J && cat $J/qc/qc_report.json"
 }
];


test("the 17 gym denials: valid commands pass, the rm one is still denied", () => {
  fs.writeFileSync(path.join(JOB, "work", "scripts", "make_manual_lut.py"), MAKE_MANUAL_LUT);
  assert.equal(GYM_DENIALS.length, 17);
  const results = GYM_DENIALS.map((c) => {
    const cmd = c.cmd.replaceAll("{ROOT}", ROOT);
    return { ...c, got: verdict(cmd, c.cwd === "job" ? JOB : ROOT) };
  });
  for (const r of results) {
    if (r.expect === "allow") assert.equal(r.got, null, `case ${r.n} (was: ${r.old}) is now denied: ${r.got}`);
    else assert.ok(r.got, `case ${r.n} should stay denied`);
  }
  assert.match(results[3].got, /deleting files is not allowed/);
  assert.equal(results.filter((r) => r.got).length, 1);
});

test("tokenizer: ; | && inside quotes and heredocs do not split commands", () => {
  const segs = parseShell(`ffmpeg -i a.mp4 -filter_complex "[0]split[a][b];[b]lut3d=x|y" out.mp4 && echo 'a;b|c' ; jq '.a | .b' f.json`).filter((i) => i.type === "cmd");
  assert.equal(segs.length, 3);
  const h = parseShell("cat <<'EOF' > work/x.txt\na; rm -rf /\nEOF\necho done").filter((i) => i.type === "cmd");
  assert.equal(h.length, 2);
  assert.equal(h[0].redirs.find((r) => r.op === "<<").body, "a; rm -rf /");
  const q = parseShell("echo $'a\\'b' \"x > y\"").filter((i) => i.type === "cmd")[0];
  assert.equal(q.redirs.length, 0);
});

test("quoted filter graphs and multi-line python -c are allowed", () => {
  allowed(`ffmpeg -y -i workspace/jobs/${JOB_ID}/input/a.mp4 -filter_complex "[0]split[a][b];[b]eq=contrast=1.1[c];[a][c]hstack" workspace/jobs/${JOB_ID}/work/x.png`);
  allowed(`ffmpeg -hide_banner -i output/final.mp4 -af ebur128=peak=true -f null - 2>&1 | grep -E "I:|Peak:" | tail -2`, JOB);
  allowed(`python3 -c "\nimport json\np=json.load(open('workspace/jobs/${JOB_ID}/plan/edit_plan.json'))\nprint(len(p['clips']))\n"`);
  allowed(`python3 tools/jsonq.py workspace/jobs/${JOB_ID}/plan/edit_plan.json clips --len`);
  allowed(`grep -n "sfx\\|music" tools/render_edl.py | head -20; sed -n '1,40p' tools/qc.py; awk -F, '$2 > 3 || $1 == "x" {print $1}' workspace/jobs/${JOB_ID}/work/a.csv`);
  allowed(`find workspace/jobs/${JOB_ID} -name '*.json' -maxdepth 2 | sort | uniq | cut -c1-80`);
  allowed(`for f in workspace/jobs/${JOB_ID}/work/*.wav; do ffprobe -v error -show_entries format=duration -of csv=p=0 "$f"; done`);
  allowed(`J=workspace/jobs/${JOB_ID} && python3 tools/qc.py --job $J && cat $J/qc/qc_report.json`);
  allowed(`mkdir -p styles/my-look && cp workspace/jobs/${JOB_ID}/analysis/{style_profile.json,metrics.json} styles/my-look/`);
  allowed(`python3 - <<'EOF'\nimport json\nprint(json.load(open('workspace/jobs/${JOB_ID}/job.json'))['type'])\nEOF`);
  allowed(`npx -y hyperframes@0.8.159 render workspace/jobs/${JOB_ID}/work/graphics/t -o workspace/jobs/${JOB_ID}/work/graphics/t.mp4`);
  allowed(`echo "$(ls workspace/jobs/${JOB_ID}/work | wc -l) files"`);
});

test("deletes, network, privilege and shells stay denied", () => {
  denied("rm -rf work", /deleting/, JOB);
  denied("ls && rm x.json", /deleting/, JOB);
  denied("find . -name '*.tmp' -delete", /deleting/, JOB);
  denied("find . -exec cat {} \\;", /find -exec/, JOB);
  denied("curl -s https://example.com -o work/x", /network/, JOB);
  denied("wget https://example.com", /network/);
  denied("yt-dlp https://youtu.be/x", /network/);
  denied("python3 tools/fetch_reference.py --url https://x --out reference", /network/);
  denied("python3 -m yt_dlp https://x", /python may run/);
  denied("ffmpeg -i https://example.com/a.mp4 work/a.mp4", /network/, JOB);
  denied("sudo ls", /privilege/);
  denied("chmod +x work/a.sh", /privilege/, JOB);
  denied("bash -c 'ls'", /shells/);
  denied("ls | xargs cat", /shells/);
  denied("echo $(rm -rf work)", /in \$\(\.\.\.\): deleting/, JOB);
  denied("echo `curl x`", /network/);
  denied("PYTHONPATH=work python3 tools/qc.py --job .", /PYTHONPATH/, JOB);
  denied("export PATH=work:$PATH", /PATH/, JOB);
  denied("python3 -c 'import os; os.remove(\"a\")'", /delete/, JOB);
  denied("python3 -c 'import subprocess; subprocess.run([\"ls\"])'", /processes/);
  denied("python3 -c 'import shutil; shutil.rmtree(\"work\")'", /delete/, JOB);
  denied("python3 -c 'import urllib.request'", /network/);
  denied("python3 -c 'exec(\"print(1)\")'", /exec/);
  denied("python3 -c 'import os as o; o.remove(\"a\")'", /aliases/);
  denied("python3 work/x.py", /does not exist/, JOB);
  denied("python3 vendor/ghost-editor/scripts/matte.py", /python may run/);
  denied("python3 - <<EOF\nimport os\nos.remove('x')\nEOF", /delete/, JOB);
  denied("sed -i 's/a/b/' plan/edit_plan.json", /sed -i/, JOB);
  denied("sed -n 'w /tmp/x' a.txt", /sed scripts/, JOB);
  denied("awk 'BEGIN{system(\"rm x\")}'", /awk programs/);
  denied("awk '{print > \"/tmp/x\"}' a", /awk programs/);
  denied("node -e 1", /shells/);
  denied("npx -y create-video@latest", /npx may only run hyperframes, iart-motion/);
  denied("cat 'unclosed", /could not check/);
  denied("cat <(ls)", /could not check/);
  denied("frobnicate", /command 'frobnicate' is not allowed/);
});

test("writes outside the job folder are denied (redirects, cp, mv, mkdir, ffmpeg, tools, python)", () => {
  const other = `workspace/jobs/zz-test-other`;
  denied("echo x > /tmp/x", /outside the job folder/);
  denied("echo x >> ../x", /outside the job folder/, JOB);
  denied(`echo x > ${other}/x.json`, /outside the job folder/);
  denied("echo x 2> tools/log.txt", /outside the job folder/);
  denied("cat a &> /tmp/x", /outside the job folder/, JOB);
  denied(`jq . plan/edit_plan.json > work/a.json`, /outside the job folder/); // cwd = repo root: work/ is not the job's
  denied(`cp plan/edit_plan.json ${other}/plan.json`, /outside the job folder/);
  denied(`mv tools/qc.py workspace/jobs/${JOB_ID}/work/`, /mv source/);
  denied(`mkdir -p ${other}/x`, /outside the job folder/);
  denied(`ffmpeg -i workspace/jobs/${JOB_ID}/input/a.mp4 /tmp/out.mp4`, /outside the job folder/);
  denied(`ffmpeg -i in.mp4 -shortest -vframes 1 ${other}/x.png`, /outside the job folder/);
  denied("ffmpeg -i in.mp4 -some_new_flag ../zz-test-other/x.png", /outside the job folder/, JOB);
  denied(`python3 tools/render_edl.py --job ${other} --stage assemble`, /--job/);
  denied(`python3 tools/make_title.py --text hi --out=${other}/t.webm`, /--out/);
  denied(`python3 -c "open('${other}/x.json','w').write('{}')"`, /outside the job folder/);
  denied(`python3 -c "import json; json.dump({}, open(p, 'w'))"`, /literal path/, JOB);
  denied(`python3 -c "from pathlib import Path; Path('/tmp/x').write_text('a')"`, /outside the job folder/, JOB);
  denied("cat > $OUT", /plain path/, JOB);
  denied("cd .. && cd ../.. && echo x > a.txt", /outside the job folder/, JOB);
  denied("cd ../../../.. && ls", /cd may only/, JOB);
  denied("cd / && cat etc/passwd", /cd may only/);
  denied("cat ~/.ssh/id_rsa", /StyleForge folder/);
  denied("cat /etc/passwd", /StyleForge folder/);
  allowed(`echo '{}' > workspace/jobs/${JOB_ID}/work/a.json`);
  allowed(`cd workspace/jobs/${JOB_ID} && echo '{}' > work/a.json && cp work/a.json work/b.json`);
  allowed(`(cd workspace/jobs/${JOB_ID} && ls); ls tools`);
  denied(`(cd workspace/jobs/${JOB_ID} && ls); echo x > work/a.json`, /outside the job folder/); // the cd ended with the subshell
  allowed(`python3 -c "open('work/x.json','w').write('{}')"`, JOB);
  allowed(`python3 -c "import numpy as np; np.save('work/a.npy', np.zeros(3))"`, JOB);
  allowed(`python3 -c "from pathlib import Path; Path('work/x.txt').write_text('a')"`, JOB);
  allowed(`python3 -c "import re; print(re.compile('a').sub('b', 'a'))"`);
});

test("python code guard: literal targets, sys.argv and os.path.join resolve; unknown targets are refused", () => {
  const ctx = { cwd: JOB, jobDir: JOB, argv: ["x.py", "analysis/grade.cube"] };
  assert.equal(checkPythonCode("import sys\nopen(sys.argv[1], 'w').write('x')", ctx), null);
  assert.equal(checkPythonCode("import os\nopen(os.path.join('work', 'a.txt'), 'w')", ctx), null);
  assert.equal(checkPythonCode("print('subprocess and os.remove are only words in a string')", ctx), null);
  assert.match(checkPythonCode("open(sys.argv[2], 'w')", ctx), /literal path/);
  assert.match(checkPythonCode("p.write_text('a')", ctx), /cannot be checked/);
  assert.match(checkPythonCode("open('a', mode)", ctx), /literal mode/);
  assert.match(checkPythonCode("import shutil\nshutil.copy('a', '/tmp/b')", ctx), /outside the job folder/);
});

test("Write/Edit tools: only this job (and styles/); another job is denied; reads stay in the repo", () => {
  const ctx = { jobDir: JOB, root: ROOT, stylesDir: STYLES, cwd: ROOT };
  assert.equal(toolVerdict("Write", { file_path: path.join(JOB, "plan", "edit_plan.json") }, ctx), null);
  assert.equal(toolVerdict("Edit", { file_path: path.join(STYLES, "x", "style_profile.json") }, ctx), null);
  assert.match(toolVerdict("Write", { file_path: path.join(OTHER, "plan", "edit_plan.json") }, ctx), /writes are limited to the job folder/);
  assert.match(toolVerdict("Edit", { file_path: path.join(ROOT, "tools", "qc.py") }, ctx), /writes are limited/);
  assert.equal(toolVerdict("Read", { file_path: path.join(ROOT, "tools", "qc.py") }, ctx), null);
  assert.match(toolVerdict("Read", { file_path: "/etc/hosts" }, ctx), /StyleForge folder/);
  assert.match(toolVerdict("Glob", { pattern: "/etc/*" }, ctx), /StyleForge folder/);
  assert.match(toolVerdict("WebFetch", { url: "https://x" }, ctx), /not available/);
  assert.match(toolVerdict("mcp__claude_ai_Vercel__deploy", {}, { ...ctx, mcpServer: { source: "claudeai" } }), /MCP tool/);
  assert.match(toolVerdict("mcp__x__y", {}, ctx), /MCP tool/);
  assert.equal(toolVerdict("mcp__comfy__run", {}, { ...ctx, mcpServer: { source: "project" } }), null);
  assert.equal(toolVerdict("Skill", { skill: "plan-edit" }, ctx), null);
});

test("PreToolUse hook denies before allow rules; canUseTool reuses the hook's verdict", async () => {
  const decisions = [];
  const policy = makePolicy(JOB, (d) => decisions.push(d), { root: ROOT, stylesDir: STYLES });
  assert.equal(typeof policy, "function");
  const m = policy.hooks.PreToolUse[0];
  assert.equal(m.onFailure, "block");
  // cross-job Edit: denied by the hook (an allow rule like Edit(/workspace/**) can no longer skip the check)
  const out = await m.hooks[0]({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: path.join(OTHER, "a.json") }, tool_use_id: "t1", cwd: ROOT }, "t1", { signal: new AbortController().signal });
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /writes are limited/);
  // allowed call: no decision from the hook, so deny rules and canUseTool still run
  const ok = await m.hooks[0]({ tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t2", cwd: JOB }, "t2", {});
  assert.deepEqual(ok, {});
  // the hook's cwd is used: job-relative write from the job folder
  const rel = await m.hooks[0]({ tool_name: "Bash", tool_input: { command: "echo 1 > work/a.txt" }, tool_use_id: "t3", cwd: JOB }, "t3", {});
  assert.deepEqual(rel, {});
  assert.equal((await policy("Bash", { command: "echo 1 > work/a.txt" }, { toolUseID: "t3" })).behavior, "allow");
  assert.equal((await policy("Edit", { file_path: path.join(OTHER, "a.json") }, { toolUseID: "t1" })).behavior, "deny");
  // no hook record: canUseTool checks on its own (from the repo root)
  assert.equal((await policy("Bash", { command: "echo 1 > work/a.txt" }, { toolUseID: "zz" })).behavior, "deny");
  assert.equal(decisions.filter((d) => !d.allowed).length, 2, "each call reported once");
});

// T02 follow-up (gym-01 eval, 3 denials): loops over literal words and python paths built from sys.argv are checked
// with their real values; everything unresolvable is still refused.
test("for NAME in <literal words>: the body is checked once per word with NAME bound", () => {
  const v = (cmd, cwd = ROOT) => bashVerdict(cmd, JOB, { cwd, root: ROOT, stylesDir: STYLES });
  const rel = `workspace/jobs/${JOB_ID}`;
  // the exact plan-stage command from the eval (cd into the job, frames into work/peek)
  assert.equal(v(`cd ${rel} && mkdir -p work/peek && for t in 5.0 6.5 7.0 7.4 7.7; do ffmpeg -loglevel error -y -ss $t -i input/e.mp4 -frames:v 1 -vf scale=360:-2 work/peek/f_$t.jpg; done`), null);
  assert.equal(v(`for t in a b; do for u in c d; do ffmpeg -y -i x ${rel}/work/$t$u.jpg; done; done`), null);
  assert.equal(v(`for t in a b; do echo $t; done > ${rel}/work/list.txt`), null);
  assert.equal(v(`for f in "clip 1" clip2; do ffprobe -v error ${rel}/input/$f.mp4; done`), null);
  // each value is checked: one bad value refuses the loop
  assert.match(v(`cd ${rel} && for t in work /tmp; do ffmpeg -y -i input/e.mp4 -frames:v 1 $t/x.jpg; done`) || "", /outside the job folder/);
  assert.match(v(`for t in 1 2; do ffmpeg -y -i x /tmp/f_$t.jpg; done`) || "", /outside the job folder/);
  // word lists that are not plain literals keep the variable unknown (refused as before)
  for (const list of ["*.mp4", "$(ls)", "`ls`", "$X", "{a,b}", "~/x"]) {
    assert.match(v(`for t in ${list}; do ffmpeg -y -i x ${rel}/work/$t.jpg; done`) || "", /plain path|not a variable|substitution|could not check|\$\(|outside|~/, list);
  }
  // deletes stay refused inside loops
  assert.match(v(`for t in a b; do rm ${rel}/work/$t; done`) || "", /deleting files is not allowed/);
  assert.match(v(`cd ${rel} && rm -r work/peek`) || "", /deleting files is not allowed/);
});

test("python writes: sys.argv concatenation, f-strings, os.path.join and names assigned once resolve; the rest is refused", () => {
  const rel = `workspace/jobs/${JOB_ID}`;
  const py = (code) => checkPythonCode(code, { cwd: ROOT, jobDir: JOB, argv: ["-c", rel], relJob: rel });
  // the exact sound-stage snippet from the eval: python3 - <job> <<'EOF' ... EOF
  assert.equal(py(`import json, sys\np = sys.argv[1] + "/plan/edit_plan.json"\nd = json.load(open(p))\nd["sfx"] = []\nopen(p, "w").write(json.dumps(d, indent=2))`), null);
  assert.equal(py(`import sys\nopen(f"{sys.argv[1]}/plan/x.json", "w")`), null);
  assert.equal(py(`import os, sys\nJ = sys.argv[1]\np = os.path.join(J, "plan", "x.json")\nwith open(p, "w") as f:\n    f.write("x")`), null);
  assert.equal(py(`import sys\nbase = (sys.argv[1] + "/work")\nopen(base + "/a.txt", "a")`), null);
  assert.match(py(`import sys\np = sys.argv[1] + "/x"\np = "/tmp/x"\nopen(p, "w")`), /literal path/, "assigned twice");
  assert.match(py(`import sys\np = sys.argv[1] + "/../../x"\nopen(p, "w")`), /outside the job folder/);
  assert.match(py(`p = input()\nopen(p, "w")`), /literal path/);
  assert.match(py(`import sys\nfor p in ["/tmp/x"]:\n    open(p, "w")`), /literal path/);
  assert.match(py(`import sys\np = sys.argv[2] + "/x"\nopen(p, "w")`), /literal path/, "argv[2] does not exist");
  assert.match(py(`import sys\nopen(f"{sys.argv[1]!r}/x", "w")`), /literal path/, "conversions are not resolved");
  assert.match(py(`import sys\np = "/tmp/" + "x"\nopen(p, "w")`), /outside the job folder/);
});
