package app.kotoba.reader;

/** Language codes and names, and a source language guessed from the script (Ask, and the Mac's translator). */
public final class Langs {
    private Langs(){}
    static final String[][] LIST={{"auto","Detect"},{"en","English"},{"ko","Korean"},{"ja","Japanese"},{"zh-Hans","Chinese (Simplified)"},{"zh-Hant","Chinese (Traditional)"},
        {"yue","Cantonese"},{"th","Thai"},{"ru","Russian"},{"fr","French"},{"de","German"},{"es","Spanish"},{"pt","Portuguese"},{"it","Italian"},{"vi","Vietnamese"},{"id","Indonesian"}};
    static String name(String code){for(String[] l:LIST)if(l[0].equals(code))return l[1];return code;}
    /** The source language from the script, when it's set to Detect. */
    static String detect(String t){
        int ko=0,kana=0,han=0,th=0,cy=0;
        for(int i=0;i<t.length();){
            int c=t.codePointAt(i);i+=Character.charCount(c);
            if(c>=0xAC00&&c<=0xD7A3||c>=0x1100&&c<=0x11FF)ko++;else if(c>=0x3040&&c<=0x30FF)kana++;else if(Character.UnicodeScript.of(c)==Character.UnicodeScript.HAN)han++;
            else if(c>=0x0E00&&c<=0x0E7F)th++;else if(c>=0x0400&&c<=0x04FF)cy++;
        }
        if(ko>0&&ko>=kana)return "ko";if(kana>0)return "ja";if(han>0)return "zh-Hans";if(th>0)return "th";if(cy>0)return "ru";
        return "en";
    }
}
