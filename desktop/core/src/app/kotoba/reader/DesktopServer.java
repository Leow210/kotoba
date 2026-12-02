package app.kotoba.reader;

import android.content.Context;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.SecureRandom;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;

/**
 * Kotoba's dictionary and vocabulary core on the Mac: the Android app's own classes (Library, Store, Yomitan…) behind a
 * local web server that serves the same interface. Only 127.0.0.1 is served, and every request needs the session cookie
 * set when the Mac app first loads the page, so other pages in a browser can't use it.
 *
 * Usage: java -cp … app.kotoba.reader.DesktopServer <data dir> <android assets dir> <desktop web dir>
 * Prints "KOTOBA PORT <n> TOKEN <t>" once listening.
 */
public class DesktopServer {
    static final String ENTRY_CSP="default-src 'self' data:; script-src 'none'; style-src 'self' 'unsafe-inline' data:; img-src 'self' data:; media-src 'self' data:; font-src 'self' data:; object-src 'none'; base-uri 'none'";

    final File data,assets,web;
    final Routes routes;
    final Library library;
    final String token;
    final List<OutputStream> listeners=new CopyOnWriteArrayList<>();
    final Sync sync;
    final Translator translator;
    final Writing writing;
    final Ask ask;
    final PhraseTranslator phrases;
    final Store store;
    final java.util.Map<String,Long> installLinks=new java.util.concurrent.ConcurrentHashMap<>();
    volatile int port;volatile boolean helperRunning;

    DesktopServer(File data,File assets,File web){
        this.data=data;this.assets=assets;this.web=web;
        Context context=new Context(data,assets);
        Store store=this.store=new Store(context);
        library=new Library(context,uri->FileChannel.open(Path.of(uri.startsWith("file://")?uri.substring(7):uri),StandardOpenOption.READ));
        WordLists wordlists=new WordLists(store.db);
        Extras extras=new Extras(library,new File(data,"extras"));
        routes=new Routes(library,store,wordlists,extras,new Routes.Host(){
            @Override public void event(String type,Object payload){DesktopServer.this.event(type,payload);}
        });
        sync=new Sync(store);
        translator=new Translator(store,data);
        writing=new Writing(translator);
        ask=new Ask(store,new Ask.Local(){
            @Override public boolean found(){return new File(translator.llm()).isFile()&&Translator.llamaServer()!=null;}
            @Override public boolean running(){return translator.running(translator.llm());}
            @Override public String chat(JSONObject body) throws Exception {return translator.chat(body);}
        },data);
        phrases=new PhraseTranslator(store,ask,translator);
        routes.books=new Books(context,store.db);
        routes.ocr=new Ocr(context,store.db);
        Ocr.spacing=new Spacing(context.getExternalFilesDir(null));
        // Apple's recognizer (the kotoba-ocr helper beside the app) for Korean; Settings can switch back to PaddleOCR.
        File ocrExe=new File(web.getParentFile().getParentFile(),"MacOS/kotoba-ocr");
        if(!ocrExe.canExecute())ocrExe=new File(web.getParentFile(),"mac/.build/release/KotobaOCR");
        if(ocrExe.canExecute())Ocr.external=new VisionOcr(ocrExe,store);
        // HunyuanOCR (a helper running the model) re-reads each Korean bubble after Apple's first pass, if it is installed.
        File hunyuanScript=new File(web.getParentFile(),"hunyuan/server.py");
        if(hunyuanScript.isFile())Ocr.blockReader=new HunyuanReader(hunyuanScript,store);Ocr.readerSpaces=true;
        routes.listening=new Listening(new File(data,"listening"));
        routes.comics=new Comics(context,store.db,uri->FileChannel.open(Path.of(uri.startsWith("file://")?uri.substring(7):uri),StandardOpenOption.READ));
        byte[] t=new byte[18];new SecureRandom().nextBytes(t);
        StringBuilder b=new StringBuilder();for(byte x:t)b.append(String.format("%02x",x));
        token=b.toString();
    }

    /** Events to the page over Server-Sent Events (import progress, toasts). */
    void event(String type,Object payload){
        String json;
        try{json=new JSONObject().put("type",type).put("data",payload==null?JSONObject.NULL:payload).toString();}catch(Exception e){return;}
        byte[] msg=("data: "+json.replace("\n","\\n")+"\n\n").getBytes(StandardCharsets.UTF_8);
        for(OutputStream o:listeners){
            try{synchronized(o){o.write(msg);o.flush();}}catch(IOException e){listeners.remove(o);}
        }
    }

    Object route(String route,JSONObject d) throws Exception {
        switch(route){
            case "library.scan":{
                // Desktop folders are plain paths.
                File root=new File(d.getString("tree"));
                JSONArray found=new JSONArray();
                routes.scanFiles(root,"",0,found,library.dictionaries(),uri->FileChannel.open(Path.of(uri),StandardOpenOption.READ));
                return found;
            }
            case "library.relink":return new JSONObject().put("fixed",0).put("missing",0);
            case "library.folders":return new JSONArray();
            case "mihon.status":return mihonStatus();
            case "mihon.setFolder":routes.store.setSetting("mihon_folder",d.getString("path"));return mihonRefresh(true);
            case "mihon.refresh":return mihonRefresh(true);
            case "sync.status":return syncStatus();
            case "sync.setFolder":routes.store.setSetting("sync_folder",d.getString("path"));return syncNow();
            case "sync.now":return syncNow();
            case "sync.wake":{
                // The phone starts Syncthing here if Android stopped it; on the Mac it runs as its own service, so just report it.
                boolean up=false;
                // The GUI port first: a bare connection to 22000 shows up in Syncthing's log as a failed TLS handshake.
                for(int p:new int[]{8384,22000})try(java.net.Socket s=new java.net.Socket()){s.connect(new InetSocketAddress(InetAddress.getLoopbackAddress(),p),400);up=true;break;}catch(Exception ignored){}
                return new JSONObject().put("running",up).put("started",false);
            }
            case "translate.config":return translator.config();
            case "translate.set":translator.set(d);return translator.config();
            case "translate":return translator.translate(d.getString("text"),d.optString("from",""),d.optString("to",""),d.optString("engine",""),d.optString("context",""));
            case "phrase.config":askShared();return phrases.config();
            case "phrase":return phrases.run(d);
            case "ask.config":askShared();return ask.config();
            case "ask.set":return ask.set(d,syncDir());
            case "ask.share":ask.unlock(d.getString("passphrase"),syncDir());return ask.config();
            case "ask.unshare":ask.unshare(syncDir());return ask.config();
            case "ask":askShared();return ask.ask(d);
            case "hanja.llm":return hanjaPicks(d);
            case "hanja.llmNames":return hanjaModelNames(d.getString("text"));
            case "pleco.phone":return plecoPhone(d.getString("text"),d.optBoolean("reader",false));
            case "captions.report":return captionsReport(d);
            case "captions.add":return captionsAdd(d);
            case "captions.want":return captionsWant();
            case "frame.ocr":return frameOcr(d);
            case "music.now":return musicNow();
            case "music.control":return musicControl(d.getString("action"),d.optDouble("t",-1));
            case "music.report":return musicReport(d);
            case "doc.list":return writing.list();
            case "doc.get":return writing.get(d.getString("id"));
            case "doc.save":return writing.save(d);
            case "doc.delete":writing.delete(d.getString("id"));return null;
            case "doc.folder":return new JSONObject().put("path",writing.dir.getPath());
            case "grammar.check":return writing.grammar(d.getString("text"),d.optString("lang",""));
            case "helper.link":{
                // A one-time link for installing the Firefox helper (see /kotoba-video.user.js).
                byte[] r=new byte[12];new SecureRandom().nextBytes(r);
                StringBuilder b=new StringBuilder();for(byte v:r)b.append(String.format("%02x",v));
                installLinks.put(b.toString(),System.currentTimeMillis());
                return new JSONObject().put("url","http://127.0.0.1:"+port+"/kotoba-video.user.js?once="+b).put("webUrl","http://127.0.0.1:"+port+"/kotoba-web.user.js?once="+b).put("helperPort",HELPER_PORT).put("helperRunning",helperRunning).put("code","kotoba:"+HELPER_PORT+":"+helperKey());
            }
            case "video.tracks":return videoTracks(new File(d.getString("path")));
            case "video.sub":return new JSONObject().put("text",videoSub(new File(d.getString("path")),d.optInt("stream",-1),d.optString("file","")));
            case "video.ocr":return videoOcr(new File(d.getString("path")),d.getDouble("time"),d.optString("lang","ja"));
            case "video.still":return new JSONObject().put("image",videoStill(new File(d.getString("path")),d.getDouble("time")));
            case "video.thumb":return new JSONObject().put("image",videoThumb(new File(d.getString("path")),d.getDouble("time")));
            case "lyrics.importPaths":{
                JSONArray ps=d.getJSONArray("paths");int ok=0;String last="",err="";
                for(int i=0;i<ps.length();i++){
                    File f=new File(ps.getString(i));
                    try{last=routes.lyrics().importLrc(f.getName(),new String(Files.readAllBytes(f.toPath()),StandardCharsets.UTF_8)).optString("title");ok++;}
                    catch(Exception e){err=f.getName()+": "+e.getMessage();}
                }
                return new JSONObject().put("count",ok).put("failed",ps.length()-ok).put("last",last).put("error",err);
            }
            case "wordlist.importPath":{
                File f=new File(d.getString("path"));
                return routes.wordlists.importText(f.getName(),new String(Files.readAllBytes(f.toPath()),StandardCharsets.UTF_8));
            }
            case "restore":{
                JSONObject backup=new JSONObject(Files.readString(Path.of(d.getString("path"))));
                return routes.store.restore(backup);
            }
            case "export":{
                // Exports go to ~/Downloads (the Mac app reveals them).
                String[] r=routes.export(d.getString("kind"),d.optJSONObject("data")==null?new JSONObject():d.getJSONObject("data"));
                if(r==null)throw new Exception("Unknown export");
                String name=d.getString("name").replaceAll("[/\\\\:]","_");
                File dir=new File(System.getProperty("user.home"),"Downloads");dir.mkdirs();
                File out=new File(dir,name);
                for(int i=2;out.exists();i++){int dot=name.lastIndexOf('.');out=new File(dir,dot>0?name.substring(0,dot)+" "+i+name.substring(dot):name+" "+i);}
                Files.writeString(out.toPath(),r[0]);
                return new JSONObject().put("path",out.getPath());
            }
            default:return routes.route(route,d);
        }
    }

    /** Opens a Pleco search on the USB-connected Android phone, without reading Pleco's dictionary files. */
    JSONObject plecoPhone(String text,boolean reader) throws Exception {
        String q=text.trim();
        if(q.isEmpty()||q.length()>4000)throw new Exception("Choose text to open in Pleco.");
        ProcessBuilder command;
        if(reader)command=new ProcessBuilder(tool("adb"),"-d","shell","am","start","-a","android.intent.action.SEND",
            "-t","text/plain","-n","com.pleco.chinesesystem/.PlecoDocumentReaderActivity","--es","android.intent.extra.TEXT",q);
        else{
            String encoded=java.net.URLEncoder.encode(q,StandardCharsets.UTF_8).replace("+","%20");
            command=new ProcessBuilder(tool("adb"),"-d","shell","am","start","-a","android.intent.action.VIEW",
                "-d","plecoapi://x-callback-url/s?q="+encoded,"-p","com.pleco.chinesesystem");
        }
        Process p=command
            .redirectErrorStream(true).start();
        String output=new String(p.getInputStream().readAllBytes(),StandardCharsets.UTF_8);
        if(p.waitFor()!=0||output.contains("Error:")||output.contains("Exception"))
            throw new Exception("Could not open Pleco on the USB-connected phone. Check that it is connected and unlocked.");
        return new JSONObject().put("text",q);
    }

    // ---------- Mihon ----------

    /** The Mihon folder mirrored from the phone (Syncthing → T7): downloads/<source>/<series>/<chapter>.cbz and autobackup/. */
    File mihonFolder(){
        String p=routes.store.setting("mihon_folder","/Volumes/T7/Mihon");
        return new File(p);
    }

    JSONObject mihonStatus() throws Exception {
        File root=mihonFolder();
        return new JSONObject().put("folder",root.getPath()).put("available",new File(root,"downloads").isDirectory())
            .put("backup",routes.store.setting("mihon_backup","")).put("scanned",Long.parseLong(routes.store.setting("mihon_scanned","0")));
    }

    /**
     * Picks up new series and chapters, then the newest Mihon backup if it hasn't been read yet (titles, categories,
     * read chapters). Quietly does nothing while the drive isn't plugged in.
     */
    synchronized JSONObject mihonRefresh(boolean force) throws Exception {
        File root=mihonFolder(),downloads=new File(root,"downloads");
        if(!downloads.isDirectory())return mihonStatus().put("changed",false);
        long newest=newestChange(downloads,0);
        boolean changed=false;
        if(force||newest>Long.parseLong(routes.store.setting("mihon_scanned","0"))){
            JSONObject r=routes.comics.scanFiles(downloads);
            routes.store.setSetting("mihon_scanned",Long.toString(Math.max(newest,System.currentTimeMillis())));
            changed=r.optInt("chapters")>0;
        }
        File[] backups=new File(root,"autobackup").listFiles((dir,n)->n.endsWith(".tachibk"));
        if(backups!=null&&backups.length>0){
            java.util.Arrays.sort(backups,(a,b)->Long.compare(b.lastModified(),a.lastModified()));
            File b=backups[0];
            String key=b.getName()+"|"+b.lastModified();
            if(force||!key.equals(routes.store.setting("mihon_backup",""))){
                routes.comics.importBackup(MihonBackup.parse(Files.readAllBytes(b.toPath())));
                routes.store.setSetting("mihon_backup",key);changed=true;
            }
        }
        if(changed)event("comics-added",new JSONObject().put("series",routes.comics.list().length()).put("chapters",0).put("quiet",true));
        return mihonStatus().put("changed",changed);
    }

    /** Latest modification under the downloads folder (series and chapter level only; cheap). */
    static long newestChange(File dir,int depth){
        long m=dir.lastModified();
        if(depth<2){File[] kids=dir.listFiles(File::isDirectory);if(kids!=null)for(File k:kids)m=Math.max(m,newestChange(k,depth+1));}
        return m;
    }

    // ---------- sync ----------

    JSONObject syncStatus() throws Exception {
        String folder=routes.store.setting("sync_folder","");
        JSONArray devices=new JSONArray();
        File[] files=folder.isEmpty()?null:new File(folder).listFiles((dir,n)->n.matches("kotoba-[0-9a-f]+\\.json")&&!n.equals(sync.fileName()));
        if(files!=null)for(File f:files)devices.put(new JSONObject().put("file",f.getName()).put("modified",f.lastModified()));
        return new JSONObject().put("folder",folder).put("device",sync.deviceId()).put("name",deviceName())
            .put("last",Long.parseLong(routes.store.setting("sync_last","0"))).put("devices",devices);
    }

    static String deviceName(){
        try{String h=InetAddress.getLocalHost().getHostName().replaceFirst("\\.local$","");return h.isEmpty()?"Mac":h;}catch(Exception e){return "Mac";}
    }

    static Sync.Folder folderAt(File dir){
        return new Sync.Folder(){
            @Override public java.util.List<String> names(){String[] n=dir.list();return n==null?new java.util.ArrayList<>():java.util.Arrays.asList(n);}
            @Override public long modified(String name){return new File(dir,name).lastModified();}
            @Override public byte[] read(String name) throws Exception {return Files.readAllBytes(new File(dir,name).toPath());}
            @Override public void write(String name,byte[] data) throws Exception {
                // Written beside and renamed, so a sync tool never picks up half a file.
                File tmp=new File(dir,"."+name+".tmp");Files.write(tmp.toPath(),data);
                Files.move(tmp.toPath(),new File(dir,name).toPath(),java.nio.file.StandardCopyOption.REPLACE_EXISTING,java.nio.file.StandardCopyOption.ATOMIC_MOVE);
            }
        };
    }
    /** The sync folder, or null when none is set or it isn't there. */
    Sync.Folder syncDir() throws Exception {
        String path=routes.store.setting("sync_folder","");
        return path.isEmpty()||!new File(path).isDirectory()?null:folderAt(new File(path));
    }
    /** Picks up an Ask key shared by another device; a problem there never blocks asking or vocabulary sync. */
    void askShared(){
        try{Sync.Folder f=syncDir();if(f!=null)ask.syncShared(f);}catch(Exception e){System.err.println("ask key sync: "+e);}
    }

    synchronized JSONObject syncNow() throws Exception {
        String path=routes.store.setting("sync_folder","");
        if(path.isEmpty())return new JSONObject().put("skipped",true);
        File dir=new File(path);
        if(!dir.isDirectory())throw new Exception("The sync folder isn’t there: "+path);
        JSONObject r=sync.run(folderAt(dir),deviceName(),library.syncDicts());
        askShared();
        if(r.optBoolean("changed"))event("synced",r);
        return r.put("status",syncStatus());
    }

    // ---------- video subtitles ----------

    static final String[] SUB_EXT={"srt","vtt","ass","ssa"};
    static String tool(String name){
        for(String dir:new String[]{"/opt/homebrew/bin","/usr/local/bin","/usr/bin"}){File f=new File(dir,name);if(f.canExecute())return f.getPath();}
        return name;
    }

    /**
     * Subtitles for a video: files beside it (Name.srt, Name.zh-HK.srt, subtitles/Name.srt…) and the text tracks
     * inside it (ffprobe). Each has a label and a language guess; picture-based tracks (PGS) can't be read as text.
     */
    JSONObject videoTracks(File video) throws Exception {
        JSONArray subs=new JSONArray();
        String base=video.getName().replaceFirst("\\.[^.]+$","");
        File dir=video.getParentFile();
        java.util.List<File> candidates=new java.util.ArrayList<>();
        for(File folder:new File[]{dir,new File(dir,"subtitles"),new File(dir,"Subtitles"),new File(dir,"subs"),new File(dir,"Subs")}){
            File[] files=folder.listFiles();if(files==null)continue;
            java.util.Arrays.sort(files);
            for(File f:files){
                String n=f.getName(),lower=n.toLowerCase(java.util.Locale.ROOT);
                if(!n.startsWith(base))continue;
                for(String ext:SUB_EXT)if(lower.endsWith("."+ext)){candidates.add(f);break;}
            }
        }
        for(File f:candidates){
            String middle=f.getName().substring(base.length()).replaceFirst("\\.[^.]+$","").replaceFirst("^[._ -]+","");
            subs.put(new JSONObject().put("kind","file").put("file",f.getPath()).put("label",(middle.isEmpty()?"Subtitles":middle)+" · "+f.getName().replaceFirst(".*\\.","").toUpperCase()+" file")
                .put("lang",langOf(middle)).put("generated",f.getParentFile().equals(dir)&&middle.toLowerCase().matches(".*(zh-hk|yue|qwen).*")));
        }
        try{
            Process p=new ProcessBuilder(tool("ffprobe"),"-v","error","-select_streams","s","-show_entries","stream=index,codec_name:stream_tags=language,title","-of","json",video.getPath()).redirectErrorStream(true).start();
            String out=new String(readAll(p.getInputStream()),StandardCharsets.UTF_8);p.waitFor();
            JSONArray streams=new JSONObject(out).optJSONArray("streams");
            if(streams!=null)for(int i=0;i<streams.length();i++){
                JSONObject st=streams.getJSONObject(i);JSONObject tags=st.optJSONObject("tags");
                String lang=tags==null?"":tags.optString("language",""),title=tags==null?"":tags.optString("title","");
                String codec=st.optString("codec_name");
                boolean text=codec.matches("subrip|ass|ssa|webvtt|mov_text|text");
                subs.put(new JSONObject().put("kind","stream").put("stream",st.getInt("index")).put("codec",codec).put("text",text)
                    .put("label",(title.isEmpty()?LANG_NAMES.getOrDefault(lang,lang.isEmpty()?"Track":lang):title)+" · built in"+(text?"":" (picture, can't be read)"))
                    .put("lang",langOf(lang+" "+title)));
            }
        }catch(Exception e){/* no ffprobe: files only */}
        return new JSONObject().put("subs",subs);
    }

    static final java.util.Map<String,String> LANG_NAMES=java.util.Map.ofEntries(
        java.util.Map.entry("eng","English"),java.util.Map.entry("jpn","日本語"),java.util.Map.entry("kor","한국어"),java.util.Map.entry("chi","中文"),java.util.Map.entry("zho","中文"),
        java.util.Map.entry("tha","ไทย"),java.util.Map.entry("vie","Tiếng Việt"),java.util.Map.entry("spa","Español"),java.util.Map.entry("ind","Indonesia"),java.util.Map.entry("rus","Русский"),
        java.util.Map.entry("yue","粵語"),java.util.Map.entry("fre","Français"),java.util.Map.entry("ger","Deutsch"),java.util.Map.entry("por","Português"),java.util.Map.entry("ara","العربية"));

    /** Kotoba's lookup language for a subtitle track: ja, zh, ko, th, ru, or "" (other). */
    static String langOf(String s){
        String x=s.toLowerCase(java.util.Locale.ROOT);
        if(x.matches(".*\\b(ja|jp|jpn|japanese)\\b.*|.*日本.*"))return "ja";
        if(x.matches(".*\\b(zh|chi|zho|yue|cmn|chs|cht|hk|tw|chinese|cantonese|mandarin)\\b.*|.*(zh-hk|zh-tw|zh-cn|中文|粵|繁|简).*"))return "zh";
        if(x.matches(".*\\b(ko|kor|korean)\\b.*|.*한국.*"))return "ko";
        if(x.matches(".*\\b(th|tha|thai)\\b.*"))return "th";
        if(x.matches(".*\\b(ru|rus|russian)\\b.*"))return "ru";
        if(x.matches(".*\\b(en|eng|english)\\b.*"))return "en";
        return "";
    }

    /** A subtitle track's text: a file as is, or a built-in track converted to SRT by ffmpeg (cached). */
    String videoSub(File video,int stream,String file) throws Exception {
        if(!file.isEmpty()){
            byte[] b=Files.readAllBytes(Path.of(file));
            return BookParser.decode(b)[0];
        }
        File cache=new File(data,"subcache");cache.mkdirs();
        String key=Integer.toHexString((video.getPath()+"|"+video.length()+"|"+video.lastModified()).hashCode())+"-"+stream+".srt";
        File out=new File(cache,key);
        if(!out.isFile()||out.length()==0){
            Process p=new ProcessBuilder(tool("ffmpeg"),"-v","error","-y","-i",video.getPath(),"-map","0:"+stream,"-f","srt",out.getPath()).redirectErrorStream(true).start();
            String err=new String(readAll(p.getInputStream()),StandardCharsets.UTF_8);
            if(p.waitFor()!=0){out.delete();throw new Exception("Couldn’t read that subtitle track"+(err.isEmpty()?"":": "+err.trim().split("\n")[0]));}
        }
        return Files.readString(out.toPath());
    }

    /** Read the lower part of a local video frame with the same OCR used for comic pages. */
    /** A still of the scene at this time (up to 720 px wide, JPEG data URL), for sentence cards. */
    String videoStill(File video,double time) throws Exception {
        if(!video.isFile())throw new IllegalArgumentException("Video file not found");
        if(!Double.isFinite(time)||time<0)throw new IllegalArgumentException("Invalid video position");
        Process p=new ProcessBuilder(tool("ffmpeg"),"-v","error","-ss",Double.toString(time),"-i",video.getPath(),
            "-an","-sn","-frames:v","1","-vf","scale='min(720,iw)':-2","-q:v","6","-f","image2pipe","-vcodec","mjpeg","pipe:1")
            .redirectError(ProcessBuilder.Redirect.DISCARD).start();
        byte[] image;
        try(InputStream in=p.getInputStream()){image=readAll(in);}
        if(p.waitFor()!=0||image.length==0)throw new Exception("Couldn’t read this video frame");
        return "data:image/jpeg;base64,"+java.util.Base64.getEncoder().encodeToString(image);
    }

    /**
     * A small frame for the seek bar's hover preview: the keyframe at or before this time (only keyframes are decoded,
     * so it's quick even far into a long episode), 320 px wide.
     */
    String videoThumb(File video,double time) throws Exception {
        if(!video.isFile())throw new IllegalArgumentException("Video file not found");
        if(!Double.isFinite(time)||time<0)throw new IllegalArgumentException("Invalid video position");
        Process p=new ProcessBuilder(tool("ffmpeg"),"-v","error","-skip_frame","nokey","-noaccurate_seek","-ss",Double.toString(time),"-i",video.getPath(),
            "-an","-sn","-dn","-frames:v","1","-vf","scale=320:-2","-q:v","5","-f","image2pipe","-vcodec","mjpeg","pipe:1")
            .redirectError(ProcessBuilder.Redirect.DISCARD).start();
        byte[] image;
        try(InputStream in=p.getInputStream()){image=readAll(in);}
        if(p.waitFor()!=0||image.length==0)throw new Exception("Couldn’t read this video frame");
        return "data:image/jpeg;base64,"+java.util.Base64.getEncoder().encodeToString(image);
    }

    JSONObject videoOcr(File video,double time,String lang) throws Exception {
        if(!video.isFile())throw new IllegalArgumentException("Video file not found");
        if(!java.util.Set.of("ja","zh","ko","th","ru").contains(lang))lang="ja";
        if(!Double.isFinite(time)||time<0)throw new IllegalArgumentException("Invalid video position");
        Process p=new ProcessBuilder(tool("ffmpeg"),"-v","error","-ss",Double.toString(time),"-i",video.getPath(),
            "-an","-sn","-frames:v","1","-vf","crop=iw:ih*0.38:0:ih*0.62","-f","image2pipe","-vcodec","mjpeg","pipe:1")
            .redirectError(ProcessBuilder.Redirect.DISCARD).start();
        byte[] image;
        try(InputStream in=p.getInputStream()){image=readAll(in);}
        if(p.waitFor()!=0||image.length==0)throw new Exception("Couldn’t read this video frame");
        JSONObject recognized=routes.ocr.recognize(image,lang);
        JSONArray blocks=recognized.getJSONArray("blocks");
        StringBuilder text=new StringBuilder();
        for(int i=0;i<blocks.length();i++){
            String line=blocks.getJSONObject(i).optString("text","").trim();
            if(!line.isEmpty()){if(text.length()>0)text.append('\n');text.append(line);}
        }
        return new JSONObject().put("text",text.toString()).put("time",time);
    }

    // ---------- Firefox helper ----------

    /** The helper's fixed address (the main server's port changes every launch). 127.0.0.1 only. */
    static final int HELPER_PORT=47823;
    /** Requests the helper may make: looking words up and saving cards, nothing else. */
    static final java.util.Set<String> HELPER_ROUTES=java.util.Set.of("lookup","gloss.rec","freq","item.similar","item.save","folders","folder.save","dicts","known.get","known.set","music.report","captions.report","frame.ocr");

    // ---------- live subtitles (a show in the browser with no subtitles in its language) ----------
    // The browser helper reports the episode and the video's time several times a second while its Live subs button is
    // on; the Mac app captures the browser's audio and a Qwen3-ASR worker turns each spoken line into text with
    // wall-clock times, which are placed on the video's own clock here. Lines are kept per episode, so a rewatch has them.

    static final class Report { final long wall; final double time; final boolean playing; final double rate;
        Report(long w,double t,boolean p,double r){wall=w;time=t;playing=p;rate=r;} }
    final java.util.ArrayDeque<Report> captionReports=new java.util.ArrayDeque<>();
    volatile String captionKey="",captionTitle="",captionLang="ko";volatile long captionLive=0;
    final java.util.Map<String,JSONObject> captionEpisodes=new java.util.HashMap<>();

    File captionFile(String key){
        try{
            byte[] h=java.security.MessageDigest.getInstance("SHA-1").digest(key.getBytes(StandardCharsets.UTF_8));
            StringBuilder b=new StringBuilder();for(int i=0;i<8;i++)b.append(String.format("%02x",h[i]));
            File dir=new File(data,"captions");dir.mkdirs();
            return new File(dir,b+".json");
        }catch(Exception e){throw new RuntimeException(e);}
    }
    synchronized JSONObject captionEpisode(String key) throws Exception {
        JSONObject ep=captionEpisodes.get(key);
        if(ep==null){
            File f=captionFile(key);
            ep=f.exists()?new JSONObject(Files.readString(f.toPath())):new JSONObject().put("key",key).put("lines",new JSONArray()).put("rev",0);
            captionEpisodes.put(key,ep);
        }
        return ep;
    }

    /** From the helper: where the video is; answers with the episode's lines newer than the helper has. */
    JSONObject captionsReport(JSONObject d) throws Exception {
        String key=d.optString("key","");
        if(key.isEmpty())return new JSONObject();
        boolean live=d.optBoolean("live",false);
        synchronized(this){
            if(live){
                if(!key.equals(captionKey)){captionReports.clear();captionKey=key;}
                captionTitle=d.optString("title","");captionLang=d.optString("lang","ko");
                captionReports.addLast(new Report(System.currentTimeMillis(),d.optDouble("time",0),d.optBoolean("playing",false),d.optDouble("rate",1)));
                while(captionReports.size()>2400)captionReports.removeFirst();// about ten minutes
                captionLive=System.currentTimeMillis();
            }else if(key.equals(captionKey))captionLive=0;
        }
        JSONObject ep=captionEpisode(key);
        int since=d.optInt("since",-1);
        JSONObject out=new JSONObject().put("rev",ep.getInt("rev"));
        if(ep.getInt("rev")!=since)out.put("lines",ep.getJSONArray("lines"));
        return out;
    }

    /** For the Mac app: capture audio now? In which language? */
    synchronized JSONObject captionsWant(){
        boolean active=captionLive>0&&System.currentTimeMillis()-captionLive<3000&&!captionReports.isEmpty()&&captionReports.peekLast().playing;
        boolean recent=captionLive>0&&System.currentTimeMillis()-captionLive<20000;
        return new JSONObject().put("active",active).put("keep",recent).put("lang",captionLang).put("key",captionKey);
    }

    /** From the Mac app: a line the worker heard, with the wall-clock times of its audio. */
    JSONObject captionsAdd(JSONObject d) throws Exception {
        long start=d.getLong("start"),end=d.getLong("end");
        double t0,t1;String key;
        synchronized(this){
            key=captionKey;
            t0=videoTime(start);t1=videoTime(end);
            // Played on after a pause, or a seek, while the line was being heard: it belongs after that.
            double resumed=resumedAt(start,end);
            if(!Double.isNaN(resumed))t0=resumed;
        }
        if(key.isEmpty()||Double.isNaN(t0)||Double.isNaN(t1)||t1<=t0)return new JSONObject().put("placed",false);
        String text=d.getString("text").trim();
        // No line lasts much longer than it takes to say (audio from before the first report once made one span 85 s).
        double longest=Math.max(2.5,text.codePointCount(0,text.length())*0.35+1.5);
        if(t1-t0>longest)t0=t1-longest;
        JSONObject ep=captionEpisode(key);
        synchronized(this){
            JSONArray lines=ep.getJSONArray("lines");
            // Heard before (rewound): the line already there stays.
            for(int i=0;i<lines.length();i++){
                JSONObject l=lines.getJSONObject(i);
                double ov=Math.min(t1,l.getDouble("t1"))-Math.max(t0,l.getDouble("t0"));
                if(ov>0.5*(t1-t0))return new JSONObject().put("placed",false).put("duplicate",true);
            }
            java.util.List<JSONObject> all=new java.util.ArrayList<>();
            for(int i=0;i<lines.length();i++)all.add(lines.getJSONObject(i));
            all.add(new JSONObject().put("t0",Math.round(t0*100)/100.0).put("t1",Math.round(t1*100)/100.0).put("text",text));
            all.sort((a,b)->Double.compare(a.optDouble("t0"),b.optDouble("t0")));
            ep.put("lines",new JSONArray(all)).put("rev",ep.getInt("rev")+1).put("title",captionTitle).put("key",key);
            Files.writeString(captionFile(key).toPath(),ep.toString());
        }
        return new JSONObject().put("placed",true).put("t0",t0).put("t1",t1);
    }

    /** The video's time where playback last resumed or jumped between two wall-clock moments (NaN if it ran straight through). */
    double resumedAt(long start,long end){
        Report prev=null;double at=Double.NaN;
        for(Report r:captionReports){
            if(r.wall>end)break;
            if(prev!=null&&r.wall>=start&&r.playing){
                boolean resumed=!prev.playing;
                boolean jumped=prev.playing&&Math.abs(r.time-(prev.time+(r.wall-prev.wall)/1000.0*prev.rate))>1.0;
                if(resumed||jumped)at=r.time;
            }
            prev=r;
        }
        return at;
    }

    /** The video's time at a wall-clock moment, from the helper's reports around it (NaN while paused). */
    double videoTime(long wall){
        Report before=null;
        for(Report r:captionReports){if(r.wall<=wall)before=r;else break;}
        if(before==null)before=captionReports.peekFirst();
        if(before==null)return Double.NaN;
        if(!before.playing)return before.time;
        return before.time+(wall-before.wall)/1000.0*before.rate;
    }

    // ---------- now playing (for synced lyrics) ----------

    /** The browser helper's report from YouTube Music, and a command waiting for it (pause, play, seek). */
    volatile JSONObject browserMusic;volatile long browserMusicAt;volatile JSONObject browserCommand;

    JSONObject musicReport(JSONObject d) throws Exception {
        browserMusic=d;browserMusicAt=System.currentTimeMillis();
        JSONObject cmd=browserCommand;browserCommand=null;
        return new JSONObject().put("command",cmd==null?JSONObject.NULL:cmd);
    }

    static final String[] MUSIC_APPS={"Spotify","Music"};
    /** The song playing in the Spotify or Music app (asked only if the app is already open), or in YouTube Music in the browser. */
    JSONObject musicNow() throws Exception {
        JSONObject best=null;
        for(String app:MUSIC_APPS){
            String out=osa("if application \""+app+"\" is running then\ntell application \""+app+"\"\n"
                +"if player state is stopped then return \"\"\n"
                +"return (name of current track) & (ASCII character 9) & (artist of current track) & (ASCII character 9) & (album of current track) & (ASCII character 9) & (duration of current track) & (ASCII character 9) & (player position) & (ASCII character 9) & (player state as string)\n"
                +"end tell\nend if\nreturn \"\"");
            String[] f=out.split("\t",-1);
            if(f.length<6||f[0].isEmpty())continue;
            double duration=num(f[3]);
            if(app.equals("Spotify"))duration/=1000;// milliseconds there, seconds in Music
            JSONObject o=new JSONObject().put("app",app.equals("Music")?"Apple Music":"Spotify").put("title",f[0]).put("artist",f[1]).put("album",f[2])
                .put("duration",duration).put("position",num(f[4])).put("playing",f[5].trim().equals("playing")).put("control",true);
            if(best==null||o.getBoolean("playing")&&!best.getBoolean("playing"))best=o;
        }
        JSONObject y=ytmDesktop();
        if(y!=null&&(best==null||y.getBoolean("playing")&&!best.getBoolean("playing")))best=y;
        JSONObject b=browserMusic;
        if(b!=null&&System.currentTimeMillis()-browserMusicAt<4000){
            double pos=b.optDouble("position",0)+(b.optBoolean("playing")?(System.currentTimeMillis()-browserMusicAt)/1000.0:0);
            JSONObject o=new JSONObject(b.toString()).put("position",pos).put("control",true);
            if(best==null||o.optBoolean("playing")&&!best.getBoolean("playing"))best=o;
        }
        return best==null?new JSONObject().put("playing",false).put("title",""):best;
    }

    /** The YouTube Music desktop app (th-ch) through its API Server plugin (authorization: none), when that is on. */
    String ytmSig="";long ytmAnchor;
    JSONObject ytmDesktop() {
        try{
            String body=ytmCall("GET","/api/v1/song",null);
            if(body==null||body.isEmpty())return null;
            JSONObject j=new JSONObject(body);
            String title=j.optString("title");if(title.isEmpty())return null;
            // The app only reports the position now and then (it can sit unchanged for many seconds), so count on from the last change.
            double el=j.optDouble("elapsedSeconds",0);boolean playing=!j.optBoolean("isPaused",false);
            String sig=title+"|"+el+"|"+playing;
            long nowMs=System.currentTimeMillis();
            if(!sig.equals(ytmSig)){ytmSig=sig;ytmAnchor=nowMs;}
            double pos=el+(playing?(nowMs-ytmAnchor)/1000.0:0);
            return new JSONObject().put("app","YouTube Music").put("title",title).put("artist",j.optString("artist")).put("album",j.optString("album"))
                .put("duration",j.optDouble("songDuration",0)).put("position",pos).put("playing",playing).put("control",true).put("ytmApi",true);
        }catch(Exception e){return null;}
    }
    static volatile String ytmToken="";
    /** Calls the app's API with a token from its one-time approval (POST /auth/kotoba), asking again if the token is refused. */
    static String ytmCall(String method,String path,String json) throws Exception {
        for(int attempt=0;attempt<2;attempt++){
            java.net.HttpURLConnection c=(java.net.HttpURLConnection)new java.net.URL("http://127.0.0.1:26538"+path).openConnection();
            c.setConnectTimeout(300);c.setReadTimeout(attempt==0?1500:30000);c.setRequestMethod(method);
            if(!ytmToken.isEmpty())c.setRequestProperty("Authorization","Bearer "+ytmToken);
            if(json!=null){c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json");c.getOutputStream().write(json.getBytes(StandardCharsets.UTF_8));}
            int code=c.getResponseCode();
            if(code==401||code==403){
                java.net.HttpURLConnection a=(java.net.HttpURLConnection)new java.net.URL("http://127.0.0.1:26538/auth/kotoba").openConnection();
                a.setConnectTimeout(300);a.setReadTimeout(30000);a.setRequestMethod("POST");
                if(a.getResponseCode()/100!=2)return null;
                ytmToken=new JSONObject(new String(a.getInputStream().readAllBytes(),StandardCharsets.UTF_8)).optString("accessToken");
                continue;
            }
            if(code/100!=2)return null;
            return new String(c.getInputStream().readAllBytes(),StandardCharsets.UTF_8);
        }
        return null;
    }

    JSONObject musicControl(String action,double t) throws Exception {
        JSONObject now=musicNow();
        String app=now.optString("app");
        if(now.optBoolean("ytmApi")){
            try{
                if(action.equals("seek"))ytmCall("POST","/api/v1/seek-to","{\"seconds\":"+t+"}");
                else if(action.equals("pause")){if(now.optBoolean("playing"))ytmCall("POST","/api/v1/toggle-play",null);}
                else if(action.equals("play")){if(!now.optBoolean("playing"))ytmCall("POST","/api/v1/toggle-play",null);}
                else ytmCall("POST","/api/v1/toggle-play",null);
            }catch(Exception ignored){}
            return musicNow();
        }
        if(app.equals("YouTube Music")){browserCommand=new JSONObject().put("action",action).put("t",t);return now;}
        String target=app.equals("Apple Music")?"Music":app.equals("Spotify")?"Spotify":null;
        if(target==null)return now;
        String verb=action.equals("pause")?"pause":action.equals("play")?"play":action.equals("seek")?"set player position to "+t:"playpause";
        osa("tell application \""+target+"\" to "+verb);
        return musicNow();
    }

    static double num(String s){try{return Double.parseDouble(s.trim().replace(',','.'));}catch(Exception e){return 0;}}
    static String osa(String script){
        try{
            Process p=new ProcessBuilder("/usr/bin/osascript","-e",script).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            String out=new String(p.getInputStream().readAllBytes(),StandardCharsets.UTF_8).trim();
            p.waitFor(3,java.util.concurrent.TimeUnit.SECONDS);
            return out;
        }catch(Exception e){return "";}
    }

    String helperKey(){
        String k=routes.store.setting("helper_key","");
        if(k.isEmpty()){byte[] r=new byte[24];new SecureRandom().nextBytes(r);StringBuilder b=new StringBuilder();for(byte v:r)b.append(String.format("%02x",v));k=b.toString();routes.store.setSetting("helper_key",k);}
        return k;
    }

    /**
     * POST /helper/<route> with the header X-Kotoba-Key: the userscript's requests from YouTube and GagaOOLala (through
     * Tampermonkey, so no browser page can make them). "show" opens a word in Kotoba's window.
     */
    void handleHelper(HttpExchange x) throws IOException {
        try{
            String path=x.getRequestURI().getPath();
            if(path.equals("/helper/ping")){send(x,200,"application/json","{\"data\":\"kotoba\"}".getBytes(StandardCharsets.UTF_8),null);return;}
            if(!x.getRequestMethod().equals("POST")||!helperKey().equals(x.getRequestHeaders().getFirst("X-Kotoba-Key"))){send(x,403,"text/plain",new byte[0],null);return;}
            String route=path.startsWith("/helper/")?path.substring(8):"";
            String body=new String(readAll(x.getRequestBody()),StandardCharsets.UTF_8).trim();
            JSONObject d=new JSONObject(body.isEmpty()?"{}":body);
            String reply;
            try{
                Object result;
                if(route.equals("show")){event("helper-show",new JSONObject().put("word",d.getString("word")));result=null;}
                else if(route.equals("entry"))result=new JSONObject().put("html",entryInline(d.getLong("rec"))).put("theme",store.setting("theme",""));
                else if(HELPER_ROUTES.contains(route))result=route(route,d);
                else throw new Exception("Not available to the helper: "+route);
                reply=new JSONObject().put("data",result==null?JSONObject.NULL:result).toString();
            }catch(Throwable e){reply=new JSONObject().put("error",e.getMessage()==null?e.toString():e.getMessage()).toString();}
            send(x,200,"application/json",reply.getBytes(StandardCharsets.UTF_8),null);
        }catch(Throwable e){try{send(x,500,"text/plain",new byte[0],null);}catch(IOException ignored){}}
    }

    static final java.util.regex.Pattern LINK_TAG=java.util.regex.Pattern.compile("<link\\b[^>]*>",java.util.regex.Pattern.CASE_INSENSITIVE);
    static final java.util.regex.Pattern HREF=java.util.regex.Pattern.compile("\\bhref\\s*=\\s*[\"']([^\"']+)[\"']",java.util.regex.Pattern.CASE_INSENSITIVE);
    static final java.util.regex.Pattern CSS_URL=java.util.regex.Pattern.compile("url\\(\\s*[\"']?([^\"')]+?)[\"']?\\s*\\)");
    static final java.util.regex.Pattern IMG_SRC=java.util.regex.Pattern.compile("(<img\\b[^>]*?\\bsrc\\s*=\\s*)([\"'])([^\"']+)\\2",java.util.regex.Pattern.CASE_INSENSITIVE);

    /**
     * An entry page with its stylesheets and images inside it, for the helper's popup: a page on YouTube can't load
     * Kotoba's resources itself (they need the session cookie), so the helper fetches this with its key instead.
     * Large files (fonts, big images) are left out; the page is shown in a frame without scripts.
     */
    String entryInline(long rec) throws Exception {
        long dict=routes.library.record(rec).getLong("dict");
        String page=routes.entryPage(rec);
        long[] budget={4_000_000};
        StringBuilder out=new StringBuilder();
        java.util.regex.Matcher m=LINK_TAG.matcher(page);int last=0;
        while(m.find()){
            out.append(page,last,m.start());last=m.end();
            String tag=m.group();java.util.regex.Matcher h=HREF.matcher(tag);
            if(!tag.toLowerCase().contains("stylesheet")||!h.find())continue;
            String href=h.group(1);
            Object[] css=resource(dict,href);
            if(css==null)continue;
            String base=href.contains("/")?href.substring(0,href.lastIndexOf('/')+1):"";
            String text=new String((byte[])css[1],StandardCharsets.UTF_8);
            out.append("<style>").append(inlineUrls(dict,base,text,budget).replace("</style","<\\/style")).append("</style>");
        }
        out.append(page.substring(last));
        // Images in the entry itself.
        String html=out.toString();
        java.util.regex.Matcher im=IMG_SRC.matcher(html);StringBuilder b=new StringBuilder();last=0;
        while(im.find()){
            b.append(html,last,im.start());last=im.end();
            String data=dataUri(dict,im.group(3),budget);
            b.append(im.group(1)).append('"').append(data==null?"":data).append('"');
        }
        b.append(html.substring(last));
        return b.toString();
    }
    String inlineUrls(long dict,String base,String css,long[] budget){
        java.util.regex.Matcher m=CSS_URL.matcher(css);StringBuilder b=new StringBuilder();int last=0;
        while(m.find()){
            b.append(css,last,m.start());last=m.end();
            String url=m.group(1).trim();
            String data=url.startsWith("data:")||url.startsWith("#")?url:dataUri(dict,url.startsWith("/")?url:base+url,budget);
            b.append("url(\"").append(data==null?"":data.replace("\"","%22")).append("\")");
        }
        return b.append(css.substring(last)).toString();
    }
    String dataUri(long dict,String href,long[] budget){
        try{
            if(href.startsWith("data:"))return href;
            Object[] f=resource(dict,href);
            if(f==null)return null;
            byte[] bytes=(byte[])f[1];
            if(bytes.length>400_000||bytes.length>budget[0])return null;
            budget[0]-=bytes.length;
            return "data:"+f[0]+";base64,"+java.util.Base64.getEncoder().encodeToString(bytes);
        }catch(Exception e){return null;}
    }
    /** {mime, bytes} for a URL as an entry page uses it: /d/<dict>/<name>, /<asset>, or relative to the dictionary. */
    Object[] resource(long dict,String href) throws Exception {
        href=href.replaceAll("[?#].*$","");
        if(href.isEmpty()||href.contains("://"))return null;
        if(href.startsWith("/d/")){
            String rest=href.substring(3);int slash=rest.indexOf('/');if(slash<0)return null;
            Object[] f=routes.dictFile(Long.parseLong(rest.substring(0,slash)),URLDecoder.decode(rest.substring(slash+1),StandardCharsets.UTF_8));
            return f==null?null:new Object[]{f[0],f[1]};
        }
        if(href.startsWith("/")){
            for(File root:new File[]{assets,web}){
                File f=new File(root,URLDecoder.decode(href.substring(1),StandardCharsets.UTF_8)).getCanonicalFile();
                if(f.isFile()&&f.getPath().startsWith(root.getCanonicalPath()+File.separator))
                    return new Object[]{href.endsWith(".css")?"text/css":"application/octet-stream",Files.readAllBytes(f.toPath())};
            }
            return null;
        }
        Object[] f=routes.dictFile(dict,URLDecoder.decode(href,StandardCharsets.UTF_8));
        return f==null?null:new Object[]{f[0],f[1]};
    }

    /** From the helper: a still of the video (its lower part, as JPEG in base64); the text Apple Vision reads in it. */
    JSONObject frameOcr(JSONObject d) throws Exception {
        if(!(Ocr.external instanceof VisionOcr v))throw new Exception("Text recognition isn’t available.");
        String b64=d.getString("image");int comma=b64.indexOf(',');if(b64.startsWith("data:")&&comma>0)b64=b64.substring(comma+1);
        String lang=d.optString("lang","auto");if(!lang.matches("[a-z]{2,4}"))lang="auto";
        JSONObject r=v.ask(lang+"\tb64:"+b64);
        return new JSONObject().put("w",r.getDouble("w")).put("h",r.getDouble("h")).put("lines",r.getJSONArray("lines"));
    }

    /**
     * Apple Vision through the kotoba-ocr helper. A helper reads one page and is then thrown away: on macOS 27 Apple's
     * text reader answers the first request of a process and then fails (CRImageReaderError) or hangs on every later
     * one, and stalls while the Neural Engine is busy (a game running). A page that fails or takes too long goes to a
     * second fresh helper; if that fails too, the error goes up and the page is read by PaddleOCR instead.
     */
    static final class VisionOcr implements Ocr.LineReader {
        final File exe;final Store store;
        VisionOcr(File exe,Store store){this.exe=exe;this.store=store;}
        /** When Apple's reader last failed or stalled: for a while after that pages go straight to PaddleOCR instead of waiting again. */
        volatile long brokenUntil;
        public boolean handles(String lang){return "ko".equals(lang)&&!"paddle".equals(store.setting("ocr_engine",""))&&System.currentTimeMillis()>brokenUntil;}
        /** One request to a fresh helper; its JSON answer. */
        synchronized JSONObject ask(String request) throws Exception {
            Exception last=null;
            for(int attempt=0;attempt<1;attempt++){
                File log=new File(System.getProperty("java.io.tmpdir"),"kotoba-ocr.log");
                Process process=new ProcessBuilder(exe.getPath()).redirectError(ProcessBuilder.Redirect.appendTo(log)).start();
                try{
                    java.io.BufferedWriter toHelper=new java.io.BufferedWriter(new java.io.OutputStreamWriter(process.getOutputStream(),StandardCharsets.UTF_8));
                    java.io.BufferedReader fromHelper=new java.io.BufferedReader(new java.io.InputStreamReader(process.getInputStream(),StandardCharsets.UTF_8));
                    toHelper.write(request+"\n");toHelper.flush();
                    java.util.concurrent.CompletableFuture<String> line=java.util.concurrent.CompletableFuture.supplyAsync(()->{try{return fromHelper.readLine();}catch(IOException e){return null;}});
                    String reply=line.get(8,java.util.concurrent.TimeUnit.SECONDS);
                    if(reply==null)throw new Exception("Text recognition stopped.");
                    JSONObject r=new JSONObject(reply);
                    if(r.has("error"))throw new Exception(r.getString("error"));
                    return r;
                }catch(java.util.concurrent.TimeoutException e){last=new Exception("Text recognition timed out.");}
                catch(Exception e){last=e;}
                finally{process.destroyForcibly();}
            }
            brokenUntil=System.currentTimeMillis()+120_000;
            throw last;
        }
        public synchronized List<Ocr.Line> read(byte[] image,String lang,int[] size) throws Exception {
            File tmp=File.createTempFile("kotoba-ocr",".img");
            try{
                Files.write(tmp.toPath(),image);
                JSONObject r=ask(lang+"\t"+tmp.getPath());
                size[0]=(int)Math.round(r.getDouble("w"));size[1]=(int)Math.round(r.getDouble("h"));
                List<Ocr.Line> lines=new java.util.ArrayList<>();
                JSONArray ls=r.getJSONArray("lines");
                for(int i=0;i<ls.length();i++){
                    JSONObject o=ls.getJSONObject(i);
                    Ocr.Line l=new Ocr.Line();
                    l.x1=(float)o.getDouble("x");l.y1=(float)o.getDouble("y");l.x2=l.x1+(float)o.getDouble("w");l.y2=l.y1+(float)o.getDouble("h");
                    l.text=o.getString("text");l.conf=(float)o.getDouble("conf");
                    lines.add(l);
                }
                return lines;
            }finally{tmp.delete();}
        }
    }


    /**
     * HunyuanOCR through hunyuan/server.py: one long-running Python process that loads the model once (about 3 s) and
     * then reads a bubble in about half a second. It is only used when its Python environment exists (settings
     * hunyuan_python and hunyuan_home; by default the one on the T7 drive) and is stopped when background reading
     * has been idle, so the 2-3 GB it holds goes back.
     */
    static final class HunyuanReader implements Ocr.BlockReader {
        final File script;final Store store;
        Process process;java.io.BufferedWriter in;java.io.BufferedReader out;
        HunyuanReader(File script,Store store){this.script=script;this.store=store;}
        File python(){return new File(store.setting("hunyuan_python","/Volumes/T7/kotoba-hunyuan-test/hv/bin/python"));}
        public boolean handles(String lang){return ("ko".equals(lang))&&!"off".equals(store.setting("hunyuan","on"))&&python().canExecute();}
        synchronized void start() throws Exception {
            if(process!=null&&process.isAlive())return;
            ProcessBuilder pb=new ProcessBuilder(python().getPath(),script.getPath());
            pb.environment().put("HF_HOME",store.setting("hunyuan_home","/Volumes/T7/kotoba-hunyuan-test/hf"));
            pb.environment().put("HF_HUB_OFFLINE","1");
            pb.environment().put("PYTORCH_ENABLE_MPS_FALLBACK","1");
            pb.redirectError(ProcessBuilder.Redirect.appendTo(new File(System.getProperty("java.io.tmpdir"),"kotoba-hunyuan.log")));
            process=pb.start();
            in=new java.io.BufferedWriter(new java.io.OutputStreamWriter(process.getOutputStream(),StandardCharsets.UTF_8));
            out=new java.io.BufferedReader(new java.io.InputStreamReader(process.getInputStream(),StandardCharsets.UTF_8));
            String ready=readLine(180);
            if(ready==null||!ready.contains("ready")){release();throw new Exception("HunyuanOCR did not start");}
        }
        String readLine(int seconds) throws Exception {
            java.util.concurrent.CompletableFuture<String> f=java.util.concurrent.CompletableFuture.supplyAsync(()->{try{return out.readLine();}catch(IOException e){return null;}});
            try{return f.get(seconds,java.util.concurrent.TimeUnit.SECONDS);}catch(java.util.concurrent.TimeoutException e){return null;}
        }
        public synchronized String read(android.graphics.Bitmap crop,String lang) throws Exception {
            try{
                start();
                java.io.ByteArrayOutputStream png=new java.io.ByteArrayOutputStream();
                crop.compress(android.graphics.Bitmap.CompressFormat.PNG,100,png);
                in.write(new JSONObject().put("png",java.util.Base64.getEncoder().encodeToString(png.toByteArray())).put("lang",lang).toString()+"\n");in.flush();
                String reply=readLine(60);
                if(reply==null){release();return null;}
                JSONObject r=new JSONObject(reply);
                return r.has("text")?r.getString("text"):null;
            }catch(Exception e){release();return null;}
        }
        public synchronized void release(){
            if(process!=null){process.destroyForcibly();process=null;}
        }
    }

    boolean authorized(HttpExchange x){
        String cookie=x.getRequestHeaders().getFirst("Cookie");
        return cookie!=null&&cookie.contains("kotoba="+token);
    }

    void handle(HttpExchange x) throws IOException {
        try{
            String path=x.getRequestURI().getPath();
            // The Firefox helper, installed by Tampermonkey before it has a Kotoba cookie. It carries the helper key,
            // so it's only served through a one-time link the Video tab makes (helper.link), valid for ten minutes.
            if(path.equals("/kotoba-video.user.js")||path.equals("/kotoba-web.user.js")){
                String q=x.getRequestURI().getRawQuery();
                // The key may come with other parameters (a browser or Tampermonkey adding its own): find it among them.
                String once="";
                if(q!=null)for(String part:q.split("&"))if(part.startsWith("once=")){once=part.substring(5);break;}
                // Not removed on use: Tampermonkey fetches the script more than once while installing (the install page, then
                // the install itself), and a second fetch of a spent link opened an "expired" tab. Ten minutes covers it.
                installLinks.values().removeIf(t->System.currentTimeMillis()-t>600_000);
                Long made=installLinks.get(once);
                File script=new File(web,path.substring(1));
                if(made==null||!script.isFile()){
                    try{Files.writeString(new File(data,"helper-install.log").toPath(),new java.util.Date()+" refused: query="+q+" known="+installLinks.size()+" agent="+x.getRequestHeaders().getFirst("User-Agent")+"\n",StandardOpenOption.CREATE,StandardOpenOption.APPEND);}catch(Exception ignored){}
                    send(x,404,"text/plain","This install link has expired. Make a new one in Kotoba › Video.".getBytes(StandardCharsets.UTF_8),null);return;
                }
                String js=Files.readString(script.toPath()).replace("__KOTOBA_KEY__",helperKey()).replace("__KOTOBA_PORT__",Integer.toString(HELPER_PORT));
                File dark=new File(assets,"dark.js");
                if(dark.isFile())js=js.replace("/*__KOTOBA_DARK__*/",Files.readString(dark.toPath()));
                send(x,200,"text/javascript",js.getBytes(StandardCharsets.UTF_8),null);
                return;
            }
            // The Mac app opens /?t=<token> once; the cookie then covers every request, including the entry frames.
            if(path.equals("/")&&("t="+token).equals(x.getRequestURI().getRawQuery())){
                x.getResponseHeaders().add("Set-Cookie","kotoba="+token+"; Path=/; HttpOnly; SameSite=Strict");
            }else if(!authorized(x)){send(x,403,"text/plain","Open Kotoba from the app.".getBytes(StandardCharsets.UTF_8),null);return;}

            if(path.startsWith("/api/")&&x.getRequestMethod().equals("POST")){
                String route=path.substring(5);
                String body=new String(readAll(x.getRequestBody()),StandardCharsets.UTF_8);
                String reply;
                try{
                    Object result=route(route,body.isEmpty()?new JSONObject():new JSONObject(body));
                    reply=new JSONObject().put("data",result==null?JSONObject.NULL:result).toString();
                }catch(Throwable e){
                    if(!(e instanceof Exception)||e.getMessage()==null)e.printStackTrace();
                    reply=new JSONObject().put("error",e.getMessage()==null?e.toString():e.getMessage()).toString();
                }
                send(x,200,"application/json",reply.getBytes(StandardCharsets.UTF_8),null);
                return;
            }
            if(path.equals("/events")){
                x.getResponseHeaders().add("Content-Type","text/event-stream");
                x.getResponseHeaders().add("Cache-Control","no-store");
                x.sendResponseHeaders(200,0);
                OutputStream o=x.getResponseBody();
                o.write(": ok\n\n".getBytes(StandardCharsets.UTF_8));o.flush();
                listeners.add(o);
                return;// kept open
            }
            if(path.startsWith("/d/")){
                String rest=path.substring(3);int slash=rest.indexOf('/');
                if(slash<0){send(x,404,"text/plain",new byte[0],null);return;}
                Object[] f=routes.dictFile(Long.parseLong(rest.substring(0,slash)),rest.substring(slash+1));
                if(f==null){send(x,404,"text/plain",("Missing: "+rest).getBytes(StandardCharsets.UTF_8),null);return;}
                send(x,200,(String)f[0],(byte[])f[1],f[2]!=null?ENTRY_CSP:null);
                return;
            }
            if(path.startsWith("/comic/")){
                Object[] f=routes.comicFile(path.substring(7));
                if(f==null){send(x,404,"text/plain",new byte[0],null);return;}
                send(x,200,(String)f[1],(byte[])f[0],null);
                return;
            }
            if(path.startsWith("/book/")){
                Object[] f=routes.bookFile(path.substring(6));
                if(f==null){send(x,404,"text/plain",new byte[0],null);return;}
                String mime=(String)f[1];
                send(x,200,mime,(byte[])f[0],mime.contains("html")?ENTRY_CSP:null);
                return;
            }
            if(path.startsWith("/listen/")){
                File f=routes.listening.file(path.substring(8));
                if(f==null){send(x,404,"text/plain",new byte[0],null);return;}
                // Audio needs byte ranges (WebKit insists, and seeking in an audiobook chapter depends on them).
                x.getResponseHeaders().add("Accept-Ranges","bytes");
                String range=x.getRequestHeaders().getFirst("Range");
                if(range!=null&&range.matches("bytes=\\d*-\\d*")&&!range.equals("bytes=-")){
                    long len=f.length();String[] se=range.substring(6).split("-",-1);
                    long start=se[0].isEmpty()?Math.max(0,len-Long.parseLong(se[1])):Long.parseLong(se[0]);
                    long end=se[0].isEmpty()||se[1].isEmpty()?len-1:Math.min(len-1,Long.parseLong(se[1]));
                    if(start>end||start>=len){x.getResponseHeaders().add("Content-Range","bytes */"+len);send(x,416,"text/plain",new byte[0],null);return;}
                    byte[] part=new byte[(int)(end-start+1)];
                    try(java.io.RandomAccessFile r=new java.io.RandomAccessFile(f,"r")){r.seek(start);r.readFully(part);}
                    x.getResponseHeaders().add("Content-Range","bytes "+start+"-"+end+"/"+len);
                    send(x,206,Library.mime(f.getName()),part,null);
                    return;
                }
                send(x,200,Library.mime(f.getName()),Files.readAllBytes(f.toPath()),null);
                return;
            }
            if(path.startsWith("/file/")){
                // Local files the player needs (subtitles next to a video), by absolute path.
                File f=new File(URLDecoder.decode(path.substring(5),StandardCharsets.UTF_8));
                if(!f.isFile()){send(x,404,"text/plain",new byte[0],null);return;}
                send(x,200,Library.mime(f.getName()).equals("application/octet-stream")?"text/plain":Library.mime(f.getName()),Files.readAllBytes(f.toPath()),null);
                return;
            }
            String asset=path.equals("/")?"index.html":path.substring(1);
            if(!asset.matches("[a-zA-Z0-9_.-]+")){send(x,404,"text/plain",new byte[0],null);return;}
            File f=new File(web,asset);
            if(!f.isFile())f=new File(assets,asset);
            if(!f.isFile()){send(x,404,"text/plain",new byte[0],null);return;}
            byte[] bytes=Files.readAllBytes(f.toPath());
            String mime=asset.endsWith(".js")?"text/javascript":asset.endsWith(".css")?"text/css":asset.endsWith(".svg")?"image/svg+xml":asset.endsWith(".woff2")?"font/woff2":"text/html";
            if(asset.equals("index.html")){
                // The desktop bridge (Kotoba.call → fetch) loads before the app's own scripts.
                String html=new String(bytes,StandardCharsets.UTF_8);
                int at=html.indexOf("<script");
                String inject="<link rel=\"stylesheet\" href=\"/desktop.css\"><script src=\"/hover-modifier.js\"></script><script src=\"/desktop.js\"></script>";
                html=at<0?html+inject:html.substring(0,at)+inject+html.substring(at);
                html=html.replace("</body>","<script src=\"/desktop-after.js\"></script><link rel=\"stylesheet\" href=\"/writer.css\"><script src=\"/writer.js\"></script><link rel=\"stylesheet\" href=\"/translate.css\"><script src=\"/translate.js\"></script></body>");
                bytes=html.getBytes(StandardCharsets.UTF_8);
            }
            send(x,200,mime,bytes,null);
        }catch(Throwable e){
            e.printStackTrace();
            try{send(x,500,"text/plain",String.valueOf(e.getMessage()).getBytes(StandardCharsets.UTF_8),null);}catch(IOException ignored){}
        }
    }

    /**
     * Hanja converter: the translator's local model (Gemma) picks each word's homograph from its sentence, one short
     * question per word (tools/hanja_bench: whole-sentence F1 96.8% with it, 93.3% with KRDICT's ⭐ alone; ~0.5 s a word).
     * The last choice is "a name" (민수 in a novel is a character, not 閔粹 from the dictionary's list of historical people).
     * d: {text: the sentence, words: [{t, base, options: [{hanja, n, gloss}]}]} → {picks: [option index, -2 for a name, or -1]}.
     */
    JSONObject hanjaPicks(JSONObject d) throws Exception {
        String sentence=d.getString("text");
        JSONArray words=d.getJSONArray("words"),picks=new JSONArray();
        for(int i=0;i<words.length();i++){
            JSONObject w=words.getJSONObject(i);
            JSONArray o=w.getJSONArray("options");
            String t=w.getString("t"),base=w.getString("base");
            StringBuilder q=new StringBuilder("Korean sentence: ")
                .append(sentence.replaceFirst(java.util.regex.Pattern.quote(t),java.util.regex.Matcher.quoteReplacement("【"+t+"】")))
                .append("\n\nWhich meaning does the word in 【】 have here? The word is ").append(base).append(".\n");
            for(int k=0;k<o.length();k++){
                JSONObject x=o.getJSONObject(k);
                q.append(k+1).append(". ").append(x.optInt("n")>0?x.optString("hanja")+" (Sino-Korean)":base+" (native Korean word, no hanja)").append(": ").append(x.optString("gloss")).append("\n");
            }
            // Not for common words: 친구 ⭐⭐⭐ alone in a line of dialogue was taken for a name.
            int stars=0;for(int k=0;k<o.length();k++)stars=Math.max(stars,o.getJSONObject(k).optInt("stars"));
            boolean nameOk=stars<=1;
            if(nameOk)q.append(o.length()+1).append(". a person's or place's name in this text, not a dictionary word (keep it in hangul)\n");
            q.append("\nAnswer with the number only.");
            JSONObject body=new JSONObject().put("messages",new JSONArray().put(new JSONObject().put("role","user").put("content",q.toString())))
                .put("max_tokens",6).put("temperature",0).put("chat_template_kwargs",new JSONObject().put("enable_thinking",false));
            java.util.regex.Matcher m=java.util.regex.Pattern.compile("\\d+").matcher(translator.chat(body));
            int k=m.find()?Integer.parseInt(m.group())-1:-1;
            picks.put(k>=0&&k<o.length()?k:nameOk&&k==o.length()?-2:-1);
        }
        return new JSONObject().put("picks",picks);
    }

    /** Hanja converter: the people the local model finds in a text, so they stay in hangul (민수, 지혜). */
    JSONObject hanjaModelNames(String text) throws Exception {
        java.util.Set<String> names=new java.util.LinkedHashSet<>();
        for(int from=0;from<text.length();){
            int to=Math.min(text.length(),from+2500);
            if(to<text.length()){int cut=Math.max(text.lastIndexOf('.',to),text.lastIndexOf('\n',to));if(cut>from+1000)to=cut+1;}
            String chunk=text.substring(from,to);from=to;
            String q="List the personal names of people (given names and full names) that appear in this Korean text. "
                +"Only proper names, not titles, roles, family words or ordinary nouns. Write each in hangul without particles, separated by commas. "
                +"If there are none, answer NONE.\n\n"+chunk;
            JSONObject body=new JSONObject().put("messages",new JSONArray().put(new JSONObject().put("role","user").put("content",q)))
                .put("max_tokens",200).put("temperature",0).put("chat_template_kwargs",new JSONObject().put("enable_thinking",false));
            java.util.regex.Matcher m=java.util.regex.Pattern.compile("[\\uAC00-\\uD7A3]{2,5}").matcher(translator.chat(body));
            while(m.find())if(chunk.contains(m.group()))names.add(m.group());
        }
        return new JSONObject().put("names",new JSONArray(names));
    }

    static void send(HttpExchange x,int status,String mime,byte[] bytes,String csp) throws IOException {
        x.getResponseHeaders().add("Content-Type",mime+(mime.startsWith("text/")||mime.contains("json")||mime.contains("javascript")?"; charset=utf-8":""));
        // Stylesheets are never cached either: a cached app.css outlived an app update by an hour (new pages unstyled).
        x.getResponseHeaders().add("Cache-Control",status==200&&!mime.startsWith("text/html")&&!mime.startsWith("text/css")&&!mime.contains("xhtml")&&!mime.equals("application/json")&&!mime.contains("javascript")?"max-age=3600":"no-store");
        x.getResponseHeaders().add("X-Content-Type-Options","nosniff");
        if(csp!=null)x.getResponseHeaders().add("Content-Security-Policy",csp);
        x.sendResponseHeaders(status,bytes.length==0?-1:bytes.length);
        if(bytes.length>0)try(OutputStream o=x.getResponseBody()){o.write(bytes);}
        else x.close();
    }

    static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out=new ByteArrayOutputStream();byte[] b=new byte[65536];int n;
        while((n=in.read(b))>0)out.write(b,0,n);
        return out.toByteArray();
    }

    public static void main(String[] args) throws Exception {
        // The core runs behind a native Swift window; Java only needs image decoding, not an AWT app.
        System.setProperty("java.awt.headless","true");
        File data=new File(args.length>0?args[0]:System.getProperty("user.home")+"/Library/Application Support/Kotoba");
        File assets=new File(args.length>1?args[1]:"android/assets");
        File web=new File(args.length>2?args[2]:"desktop/web");
        DesktopServer s=new DesktopServer(data,assets,web);
        // A fixed port (when free) keeps the page's address, and so its saved settings, the same from one launch to the next.
        HttpServer http;
        try{http=HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(),args.length>3?Integer.parseInt(args[3]):47824),64);}
        catch(java.net.BindException busy){http=HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(),0),64);}
        http.createContext("/",s::handle);
        http.setExecutor(Executors.newFixedThreadPool(16));
        http.start();
        // Sync every 30 seconds while the app is open (only reads/writes when something changed).
        java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r->{Thread th=new Thread(r,"sync");th.setDaemon(true);return th;})
            .scheduleWithFixedDelay(()->{
                try{s.syncNow();}catch(Exception e){System.err.println("sync: "+e.getMessage());}
                try{s.mihonRefresh(false);}catch(Exception e){System.err.println("mihon: "+e.getMessage());}
            },5,30,java.util.concurrent.TimeUnit.SECONDS);
        s.port=http.getAddress().getPort();
        s.routes.upgradeIndexesLater();
        try{
            HttpServer helper=HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(),HELPER_PORT),16);
            helper.createContext("/helper/",s::handleHelper);
            helper.setExecutor(Executors.newFixedThreadPool(4));
            helper.start();s.helperRunning=true;
        }catch(IOException e){System.err.println("helper port "+HELPER_PORT+" is busy: "+e.getMessage());}
        System.out.println("KOTOBA PORT "+http.getAddress().getPort()+" TOKEN "+s.token);
        System.out.flush();
        // The Mac app holds our stdin open; when it quits or crashes, stdin closes and the core goes with it.
        if(System.getenv("KOTOBA_STANDALONE")==null){
            Thread watch=new Thread(()->{
                try{while(System.in.read()>=0){}}catch(IOException ignored){}
                System.exit(0);
            },"parent-watch");
            watch.setDaemon(true);watch.start();
        }
    }
}
