package app.kotoba.reader;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Korean in mixed script (國漢文): the hanja spellings come from the Korean dictionaries' own homograph heads
 * (STDICT and KRDICT: 사과¹ 〔沙果/砂果〕, the hanja dictionary: 【料理하다】). Pure text work, so it is tested on the desktop;
 * Library.hanjaText picks the word and its homograph.
 */
public final class Hanja {
    private Hanja(){}

    /** One homograph of a word: its hanja spellings (none for a native word), importance (KRDICT's ⭐) and a short gloss. */
    public static final class Sense {
        public final String word,gloss;
        public final List<String> hanja;
        public final int stars;
        Sense(String word,List<String> hanja,int stars,String gloss){this.word=word;this.hanja=hanja;this.stars=stars;this.gloss=gloss;}
        public boolean nativeWord(){return hanja.isEmpty();}
        @Override public String toString(){return word+(hanja.isEmpty()?"":"〔"+String.join("/",hanja)+"〕")+"★"+stars;}
    }

    static final Pattern BOLD=Pattern.compile("font-weight:\\s*bold;?\"[^>]*>([^<]+)<");
    static final Pattern BRACKET=Pattern.compile("〔([^〕]*)〕");
    static final Pattern LENTICULAR=Pattern.compile("【([^】]*)】");

    /**
     * The homographs in a Yomitan Korean entry, in the dictionary's order. Each yt-sense block is one homograph whose head
     * (before the first &lt;div) holds the bold word, its number and 〔hanja〕; blocks for another word (a -하다 form listed
     * on the noun's page) are left out. A dictionary without heads (the hanja dictionary) gives its 【…】 spelling.
     */
    public static List<Sense> senses(String html,String word){
        List<Sense> out=new ArrayList<>();
        String[] blocks=html.split("<div class=\"yt-sense\">");
        for(int b=1;b<blocks.length;b++){
            String block=blocks[b];
            int tagsEnd=block.indexOf("yt-gloss");
            String tags=tagsEnd<0?"":block.substring(0,tagsEnd);
            int stars=0;for(int i=0;i<tags.length();i++)if(tags.charAt(i)=='⭐')stars++;
            int gloss=tagsEnd<0?0:block.indexOf('>',tagsEnd)+1;
            int headEnd=block.indexOf("<div",gloss);
            String head=headEnd<0?block.substring(gloss):block.substring(gloss,headEnd);
            Matcher bold=BOLD.matcher(head);
            if(bold.find()){
                if(!plain(bold.group(1)).equals(word))continue;
                Matcher m=BRACKET.matcher(head);
                List<String> spellings=m.find()?spellings(m.group(1)):new ArrayList<>();
                out.add(new Sense(word,spellings,stars,glossText(headEnd<0?"":block.substring(headEnd))));
            }else{
                Matcher m=LENTICULAR.matcher(block);
                if(m.find())out.add(new Sense(word,spellings(m.group(1)),stars,""));
            }
        }
        return out;
    }

    /** 각자도생-하다 → 각자도생하다 (the dictionary's word-break marks); an affix keeps its hyphen (수- is not 수). */
    static String plain(String s){return s.trim().replaceAll("(?<=\\S)[-^·‐▽▼ ](?=\\S)","").replaceAll("[\\^▽▼]","");}

    /** 沙果/砂果 → [沙果, 砂果]; only spellings with a hanja in them. */
    static List<String> spellings(String bracket){
        List<String> out=new ArrayList<>();
        for(String s:bracket.split("[/,，、]")){
            s=s.replaceAll("[-^·‐▽▼ ]","").trim();
            if(!s.isEmpty()&&hasHan(s)&&!out.contains(s))out.add(s);
        }
        return out;
    }

    /** The first meaningful line of a homograph's text, for picking between them (りんご【林檎】, 잘못을 용서함.). */
    static String glossText(String html){
        String t=html.replaceAll("(?s)<details.*?</details>","").replaceAll("<[^>]+>","\n").replace("&nbsp;"," ").replace("&lt;","<").replace("&gt;",">").replace("&amp;","&");
        for(String line:t.split("\n")){
            String s=line.replaceAll("^\\s*(「[^」]*」|『[^』]*』|［[^］]*］|\\[[^\\]]*\\]|\\d+\\.)\\s*","").replaceAll("^\\s*(「[^」]*」|『[^』]*』)\\s*","").trim();
            if(s.length()<2)continue;
            return s.length()>48?s.substring(0,48)+"…":s;
        }
        return "";
    }

    static boolean han(int cp){
        Character.UnicodeScript s=Character.UnicodeScript.of(cp);
        return s==Character.UnicodeScript.HAN;
    }
    static boolean hasHan(String s){return s.codePoints().anyMatch(Hanja::han);}
    static boolean hangul(int c){return c>=0xAC00&&c<=0xD7A3;}

    /**
     * Lines a hanja spelling up with its hangul word, one hanja per syllable: 各自圖生하다 over 각자도생하다 gives
     * [各,自,圖,生,null,null]. One stretch of other letters may stand for the rest (市內bus over 시내버스). null when they
     * don't line up (a hangul letter differs, or more than one stretch of other letters).
     */
    public static String[] align(String word,String hanja){
        int[] cps=hanja.codePoints().toArray();
        int fixed=0,runs=0;
        for(int i=0;i<cps.length;i++){
            if(han(cps[i])||hangul(cps[i]))fixed++;
            else if(i==0||han(cps[i-1])||hangul(cps[i-1]))runs++;
        }
        if(runs>1)return null;
        int wild=word.length()-fixed;
        if(runs==0?wild!=0:wild<1)return null;
        String[] map=new String[word.length()];
        int w=0;boolean seenHan=false;
        for(int i=0;i<cps.length;i++){
            int c=cps[i];
            if(han(c)){if(w>=word.length())return null;map[w++]=new String(Character.toChars(c));seenHan=true;}
            else if(hangul(c)){if(w>=word.length()||word.charAt(w)!=c)return null;w++;}
            else if(i==0||han(cps[i-1])||hangul(cps[i-1]))w+=wild;
        }
        return w==word.length()&&seenHan?map:null;
    }

    /**
     * The surface form with the word's hanja put in where it still matches the dictionary word letter for letter:
     * 공부했어요 with 공부하다 → 工夫했어요, 사과를 with 사과 → 沙果를. Letters past the shared start keep their hangul.
     */
    public static String apply(String surface,String word,String[] map){
        if(map==null)return surface;
        StringBuilder sb=new StringBuilder();
        int n=Math.min(surface.length(),word.length());
        int i=0;
        for(;i<n&&surface.charAt(i)==word.charAt(i);i++)sb.append(map[i]!=null?map[i]:String.valueOf(surface.charAt(i)));
        return sb.append(surface,i,surface.length()).toString();
    }

    /** How many hanja a converted word would get (for leaving single-hanja words in hangul). */
    public static int hanCount(String[] map,String surface,String word){
        if(map==null)return 0;
        int n=0,max=Math.min(surface.length(),word.length());
        for(int i=0;i<max&&surface.charAt(i)==word.charAt(i);i++)if(map[i]!=null)n++;
        return n;
    }
}
