# Throwaway: first setup on a clean Mac, clicked as a person would, by what is on screen. Made-up person only.
import hashlib, os, re, subprocess as sp, sys, time, base64
TMP=os.environ["RUNNER_TEMP"]; OUT=TMP+"/out"; AX=TMP+"/ax"; APP=sys.argv[1]
os.makedirs(OUT,exist_ok=True)
L,S="app.life.mac","com.apple.systempreferences"
DIALOGS=["com.apple.SecurityAgent","com.apple.LocalAuthentication.UIAgent","com.apple.UserNotificationCenter","com.apple.accessibility.universalAccessAuthWarn","com.apple.coreservices.uiagent","com.apple.controlcenter"]
PW="walk-"+os.urandom(4).hex(); T0=time.time(); N=0
def sh(*a,t=60):
    try: r=sp.run(a,capture_output=True,text=True,timeout=t); return r.returncode,(r.stdout+r.stderr)
    except sp.TimeoutExpired: return 124,"timeout"
def ax(*a): return sh(AX,*a,t=40)
def say(*a): print(f"[{time.time()-T0:6.1f}]",*a,flush=True)
def tree(app=L): return ax("tree",app)[1]
KEY=re.compile(r"(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])"); SHOWN=""
def brief(t): return KEY.sub("<a key>",brief_(t))
def brief_(t): return "\n".join(x[:170] for x in t.splitlines() if "AXGroup" not in x and "AXMenu" not in x)[:5000]
def see(name,full=False):
    global N; N+=1; p=f"{OUT}/{N:02d}-{name}"
    sh("screencapture","-x",p+".png"); sh("sips","-Z","1100","-s","format","jpeg","-s","formatOptions","45",p+".png","--out",p+".jpg")
    try:
        b=base64.b64encode(open(p+".jpg","rb").read()).decode()
        print(f"@@IMG {N:02d}-{name}"); [print("@@ "+b[i:i+4000]) for i in range(0,len(b),4000)]; print("@@END",flush=True)
    except OSError as e: say("no picture",e)
    t=tree(); say(f"--- {N:02d} {name}"); print(brief(t))
    if full:
        for a in [S]+DIALOGS:
            d=tree(a)
            if "not running" not in d and d.strip(): print("== "+a); print(brief(d))
    sys.stdout.flush(); return t
MODE=open("scratch/mode").read().strip(); LATER=0
def disk_key():
    try: return open(os.path.expanduser("~/Library/Application Support/Life/state/backup.key")).read().strip()
    except OSError: return ""
def link_of(out): return (re.search(r"life://pair\?[^\s\"]+",out) or [""])[0]
def has(w,app=L): return ax("has",app,w)[0]==0
def wait(w,secs=30,app=L):
    end=time.time()+secs
    while time.time()<end:
        if has(w,app): return True
        time.sleep(.5)
    say("!! never saw",w); return False
def press(w,app=L):
    ok=ax("press",app,"="+w,"AXButton")[0]==0 or ax("click",app,"="+w,"AXButton")[0]==0
    say("press",w,"ok" if ok else "NOT FOUND"); return ok
def pid(): return sh("pgrep","-x","Life")[1].split()
def dialogs():
    """Answers what macOS itself asks."""
    did=False
    for a in DIALOGS:
        t=tree(a)
        if "not running" in t or "AXButton" not in t: continue
        if a==UNC and ALERT in t: did=clear_alert() or did; continue
        say("macOS asks via",a); print(brief(t)[:1500])
        if "password" in t.lower() and a in DIALOGS[:2]:
            password(a); did=True; continue
        for b in ["Allow Full Access","Allow","OK","Continue","Open System Settings"]:
            if f"[{b}" in t and press(b,a): did=True; break
    return did
def password(app):
    for _ in range(3):
        if not clear_alert(): break
    """macOS asks for an administrator: this machine's own throwaway one."""
    if ax("click",app,"=Anka","AXTextField")[0]!=0: say("no name field",app)
    sh("osascript","-e",'tell application "System Events" to keystroke "a" using command down'); sh(AX,"words","walker"); time.sleep(.3)
    ax("click",app,"password","AXTextField"); sh("osascript","-e",'tell application "System Events" to keystroke "a" using command down'); sh(AX,"type",PW); say("administrator given to",app); time.sleep(3)
UNC="com.apple.UserNotificationCenter"; ALERT="bypass the system private window picker"; ALERTS=[]
def approvals():
    f=os.path.expanduser("~/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist")
    return sh("sudo","-n","plutil","-p",f)[1].strip()[:900]
def clear_alert(how="press"):
    """macOS's screen recording alert: answered, and written down each time it comes."""
    if ALERT not in tree(UNC): return False
    ALERTS.append(round(time.time()-T0)); say("SCREEN ALERT number",len(ALERTS),"front app",sh("lsappinfo","info","-only","name",sh("lsappinfo","front")[1].strip())[1].strip())
    if len(ALERTS)<4: print("approvals before:",approvals())
    rc=ax(how,UNC,"=Allow","AXButton")[0]; time.sleep(1.5); gone=ALERT not in tree(UNC); say("Allow by",how,rc,"| gone after 1.5 s:",gone)
    if len(ALERTS)<4: print("approvals after:",approvals())
    return True
def watch_alerts(secs):
    """Other apps in front and somebody at the Mac: how often does macOS ask again?"""
    say("WATCH for",secs,"s; alerts so far",ALERTS); end=time.time()+secs; n=0; start=len(ALERTS)
    while time.time()<end:
        n+=1
        if n%6==1: sh("open","-a","TextEdit" if n%12==1 else "Calculator")
        ax("click","com.apple.calculator" if n%12>6 else "com.apple.TextEdit","","AXWindow"); sh("osascript","-e",'tell application "System Events" to key code 123'); time.sleep(4)
        clear_alert("press" if len(ALERTS)%2==0 else "click")
    say("WATCH over: alerts during it",ALERTS[start:],"all",ALERTS); print("approvals at the end:",approvals()); see("watched",True)
    print(sh("sh","-c","ps axo pid,etime,command | grep -i 'life-screen' | grep -v grep")[1]); print(sh("log","show","--last","6m","--style","compact","--predicate",'process == "replayd" AND (eventMessage CONTAINS[c] "approv" OR eventMessage CONTAINS[c] "alert" OR eventMessage CONTAINS[c] "prompt")',t=90)[1][-3500:])
def ignore_alert(secs):
    """The alert is left alone while somebody works in other apps; then every Allow it takes is counted."""
    for _ in range(3): dialogs(); time.sleep(1)
    say("IGNORE the alert for",secs,"s of work in other apps"); t0=time.time(); first=None; n=0
    while time.time()-t0<(secs if first is None else secs+first):
        n+=1
        if n%6==1: sh("open","-a","TextEdit" if n%12==1 else "Calculator")
        sh("osascript","-e",'tell application "System Events" to key code 123'); ax("click","com.apple.calculator" if n%12>6 else "com.apple.TextEdit","","AXWindow"); time.sleep(3)
        t=tree(UNC)
        if ALERT in t and first is None: first=time.time()-t0; say("first alert after",round(first),"s"); see("alert-first",True)
        if n%5==0: say("alerts listed at once:",t.count(ALERT),"uses:",(re.search(r"app.life.mac.*?UsageCount\D*(\d+)",approvals(),re.S) or [0,"?"])[1])
        if time.time()-t0>400: break
    see("alert-left",True); say("now answer: how many Allows?"); k=0; quiet=time.time()
    while k<60 and time.time()-quiet<25:
        if ALERT in tree(UNC): ax("press",UNC,"=Allow","AXButton"); k+=1; quiet=time.time(); say("Allow number",k)
        time.sleep(.7)
    say("ALLOWS NEEDED",k); print("approvals:",approvals()); see("alert-answered",True); watch_alerts(60)
def switch(what):
    """Turns Life on in the System Settings list that is open."""
    if not wait("Life",25,S): see("settings-without-life-"+what,True); return False
    time.sleep(1.5); rc,o=ax("toggle",S,"Life"); say("switch",what,rc,o.strip()); time.sleep(2.5)
    see("switch-"+what,True)
    for _ in range(4):
        t=tree(S)
        if "Modify Settings" in t: password(S)
        elif not dialogs(): break
        time.sleep(1)
    see("switched-"+what,True)
    return rc==0
def background():
    """Login Items' switch for Life's background helper."""
    if not wait("App Background Activity",25,S): see("no-login-items",True); return
    time.sleep(1); say("background switch",ax("background",S,"Life")); time.sleep(3); see("background-pressed",True)
    for _ in range(4):
        t=tree(S)
        if "Modify Settings" in t: password(S)
        elif any("password" in tree(a).lower() for a in DIALOGS[:2]): dialogs()
        else: break
        time.sleep(2)
    say("background switch now",ax("background",S,"Life"))
def reopened(old,secs=40):
    end=time.time()+secs
    while time.time()<end:
        now=pid()
        if now and now!=old: return True
        time.sleep(.5)
    return False
say(sh("sw_vers")[1], sh("csrutil","status")[1], ax()[1], sh("whoami")[1])
say("admin account",sh("sudo","-n","sysadminctl","-addUser","walker","-password",PW,"-admin")[0],"works",sh("dscl",".","-authonly","walker",PW)[0])
say("permissions this image starts with",sh("sudo","-n","sqlite3","/Library/Application Support/com.apple.TCC/TCC.db","select service,client,auth_value from access")[1])
say("copy",sh("ditto",APP,"/Applications/Life.app",t=300)); sh("open","/Applications/Life.app")
drive=os.path.expanduser("~/Library/CloudStorage/GoogleDrive-robin@example.com/My Drive"); say("made-up cloud drive",sh("mkdir","-p",drive))
wait("Start",120); see("welcome",True); press("Start")
wait("Full Disk Access",60); time.sleep(2); see("permissions",True)
# Every permission a person meets, in the order Life opens them.
for turn in range(9):
    t=tree(); old=pid()
    if "Full Disk Access" not in t: break
    row=next((r for r in ["Full Disk Access","Screen Recording","Screen & System Audio Recording","Accessibility","Login Items","Open at Login"] if r in t),"?")
    m=re.search(r"\[(Allow \d+ in a row)",t)
    if "[Reopen Life" in t:
        press("Reopen Life"); say("came back",reopened(old,40)); wait("Full Disk Access",40); time.sleep(3); see(f"reopened-{turn}"); continue
    if "[Open Settings" in t:
        press("Open Settings"); time.sleep(5); dialogs(); time.sleep(1)
        if tree(S).startswith("not running"): say("Settings did not open"); see(f"no-settings-{turn}",True)
        else: switch(f"turn{turn}")
        # macOS's own "Quit & Reopen", or Life's.
        for a in [S,"com.apple.UserNotificationCenter",L]:
            if has("Quit & Reopen",a): see(f"quit-reopen-{turn}"); press("Quit & Reopen",a); break
        if reopened(old,6): say("Life came back by itself",old,"->",pid())
        elif not pid(): say("!! Life did not come back"); see("not-back",True); sh("open","/Applications/Life.app")
        sh("open","-b",L); wait("Full Disk Access",20); time.sleep(2); see(f"permissions-after-{turn}")
    elif m or "[Allow]" in t or "[Allow |" in t:
        press(m.group(1) if m else "Allow")
        for _ in range(12):
            time.sleep(2); dialogs()
        see(f"quick-{turn}",True)
    else: break
see("permissions-end",True)
sh("killall","System Settings")
last=""; same=0;  reopenedScreen=False; seen=[]
RULES=[("Is this you?",["That’s me"]),("Which AI should Life use?",["Set up later"]),("How do you want to start?",["Set up later"]),
 ("Find anything you saw",["Turn it on","Continue","Not now"]),("Use this computer from your phone",["Turn it on","Continue","Not now"]),
 ("What should Life read?",["Continue","Skip for now"]),("How far back should Life read?",["Skip for now","Continue"]),
 ("Where should Life keep a copy?",["Back up here","Skip for now"]),("Keep this key somewhere safe",["I saved it"]),("Your recovery key",["Continue"]),("Unlock this Mac from your phone?",["Set up unlock","Open Login Items","Open Settings","Turn it on","Done","Continue","Try again"])]
def key(t): return re.sub(r" -?\d+,-?\d+$","",t,flags=re.M)
for i in range(60):
    t=tree(); k=key(t)
    if k!=last:
        same=0; last=k; see(f"page-{i}")
    else:
        same+=1
        if same>12: say("!! stuck"); see("stuck",True); break
    rule=next((r for r in RULES if r[0] in t),None)
    if rule and rule[0] not in seen: seen.append(rule[0]); say("PAGE",rule[0])
    if "Is this you?" in t:
        ax("click",L,"Name","AXTextField"); sh("osascript","-e",'tell application "System Events" to keystroke "a" using command down'); sh(AX,"type","Robin Alder"); time.sleep(1)
    if "Use this computer from your phone" in t and not reopenedScreen:
        reopenedScreen=True; old=pid(); say("quit midway and open again"); sh("osascript","-e",'tell application id "app.life.mac" to quit'); time.sleep(4)
        sh("killall","Life"); time.sleep(1); sh("open","/Applications/Life.app"); time.sleep(8); t2=see("reopened-midway"); say("resumes at the unanswered use:", "Use this computer from your phone" in t2); continue
    if "Where should Life keep a copy?" in t and "off [Back up here" in t and "Found on this Mac" in t:
        say("pick the folder",ax("click",L,"Found on this Mac","AXButton")); time.sleep(2); t=see("folder-picked")
    if "Keep this key somewhere safe" in t and not SHOWN:
        m=KEY.search(t); say("PAGE recovery key; a key is shown:",bool(m))
        if m:
            SHOWN=m.group(0); say("it is the key on this Mac",SHOWN==disk_key()); press("Copy"); time.sleep(1); say("Copy gives the same key",sh("pbpaste")[1].strip()==SHOWN); see("key-copied")
            old=pid(); say("quit on the key page and open again"); sh("osascript","-e",'tell application id "app.life.mac" to quit'); time.sleep(5); say("quit took",pid()!=old,pid())
            sh("killall","Life"); time.sleep(1); sh("open","/Applications/Life.app"); wait("Keep this key somewhere safe",40); t2=see("key-after-reopen"); m2=KEY.search(t2); say("the same key after reopening",bool(m2) and m2.group(0)==SHOWN); continue
    if "Now your phone" in t:
        say("PAGE pair; recovery key page seen before it:",bool(SHOWN),"| a key is on this Mac:",bool(disk_key()))
        if MODE=="ignore": ignore_alert(90); break
        if MODE=="later":
            LATER+=1; dialogs(); time.sleep(2); press("Pair later"); time.sleep(5); see("after-pair-later",True)
            if LATER>3: break
            continue
        dialogs(); sh("killall","System Settings"); sh("open","-b",L); time.sleep(6); p=OUT+"/qr.png"
        for n in range(6):
            dialogs(); time.sleep(3); sh("screencapture","-x",p); q=sp.run([AX,"qr",p],capture_output=True,text=True); link=link_of(q.stdout); say("QR readable on screen",bool(link),"try",n+1)
            if not link: print("raw:",q.returncode,repr(q.stdout[:600]),repr(q.stderr[:600])); continue
            r=sp.run(["bun","scratch/pair.ts",link,hashlib.sha256(disk_key().encode()).hexdigest()],capture_output=True,text=True,timeout=120); say("phone pairs",r.returncode); print(KEY.sub("<a key>",r.stdout[-2500:]+r.stderr[-1500:]),flush=True)
            if "paired over" in r.stdout: break
        time.sleep(5); see("after-pair",True)
        if "Unlock this Mac from your phone?" in tree(): continue
        if r0:=next((b for b in ["Continue","Done","Not now","Skip for now","Pair later"] if press(b)),None): time.sleep(3); continue
        break
    dialogs()
    if "Unlock this Mac from your phone?" in t:
        unlocks=globals().get("unlocks",0)+1; globals()["unlocks"]=unlocks
        say("helper",sh("sh","-c","launchctl print system/com.ericedouard.life.unlock | grep -E 'state|parent|last exit|runs|pid ='; pgrep -fl -- --unlock-daemon")[1])
        if unlocks==4 and "Can’t confirm access" in t:
            see("unlock-cannot-confirm",True); say("turn the setting on in the file, so Life registers the helper itself")
            import json as j; f=os.path.expanduser("~/Library/Application Support/Life/state/settings.json"); d=j.load(open(f)); d.setdefault("host",{})["unlockFromPhone"]=True; j.dump(d,open(f,"w")); time.sleep(20); see("after-setting",True)
        if unlocks>10: see("unlock-gave-up",True); press("Not now"); time.sleep(4); continue
        if "[Open Login Items" in t: press("Open Login Items"); time.sleep(6); background(); sh("open","-b",L); time.sleep(4); see("back-from-login-items",True); continue
    if not any(press(b) for b in (rule[1] if rule else ["Continue","Not now","Skip for now","Done"]) if f"off [{b}" not in t and (f"[{b}]" in t or f"[{b} |" in t)): time.sleep(5)
    time.sleep(3)
see("end",True)
if MODE!="ignore": watch_alerts(200)
say("pages:",seen); say("mode",MODE,"| recovery key page seen:",bool(SHOWN)); say("backup on disk",sh("find",drive,"-maxdepth","3")[1][:600]); say("version",sh("defaults","read","/Applications/Life.app/Contents/Info.plist","CFBundleShortVersionString")[1])
say("helper at the end",sh("sh","-c","launchctl print system/com.ericedouard.life.unlock; pgrep -fl -- --unlock-daemon; grep -o '\"unlockFromPhone\":[a-z ]*' \"$HOME/Library/Application Support/Life/state/settings.json\"")[1][:2500])
print(sh("sh","-c",'tail -n 25 "$HOME/Library/Application Support/Life/"*/logs/*.log "$HOME/Library/Logs/Life/"*.log 2>/dev/null | tail -120')[1])
