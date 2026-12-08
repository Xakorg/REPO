var F=4163,E=[7],W=0xFFFFFF,G=0x8FA3B8,A=0x10B981,M=0x34D399,O=0xF59E0B,R=0xEF4444;
var GA=/*BANDFORGE_GMAIL_JSON*/[],GC=/*BANDFORGE_CHAT_JSON*/[],GT=/*BANDFORGE_TASKS_JSON*/[],GN=/*BANDFORGE_NOTES_JSON*/[],GK=/*BANDFORGE_CAL_JSON*/[],GM=/*BANDFORGE_MUSIC_JSON*/[],GD=/*BANDFORGE_DRAFT_JSON*/[];
var Q=[],S=0,TP=0,PG=0,CP=0,NS=0,NF=-1,ED=0,PM=0,PP=0,PS=null,PD=0;
var CW=0,CD=0,MI=0,MP=0,PR=0,HV=8,SV=12,RT=0,SP=0;
var ID="",BT="",BS="",BD=[],BR=2,PA=3,NP=0,PX="",PAD=[],PT=0,NW=0;
var OB=[],SK=[],SD=1,SG=0,SS=0,HI=0,G4=[],GS=0,FY=3,FP=2,FX=9,FT=0,FS=0,FH=0;
var PSH=0,PGO=0,PRS="",TF=0,TL=["ALL"],DI=0,TK=0,TODAY="",TI="",ST="";
var TT=["BANDFORGE OS","GMAIL","GMAIL","REPLY","DRAW","CHAT","CHAT","CHAT","TASKS","NOTES","NOTE","CALENDAR","WEEK","DAY","MUSIC","REMOTE","ARCADE","SNAKE","2048","FLAPPY","PENALTY","SYNC"];
var PAR=[-1,0,1,2,2,0,5,6,0,0,9,0,11,12,0,0,0,16,16,16,16,0];
var KD=[808,257,290,97,100,520,257,290,321,481,2,257,264,2,97,360,520,1136,1136,1136,1136,289];
var AL=["SYNC","","REPLY","SEND","SEND","","","REPLY","","NEW","","","","","PLAY","HOME","","RESET","RESET","FLAP","NEW","CLEAR"];
var IC=["Info.bin","up.bin","down.bin","left.bin"],IC2=["right.bin","n_2.bin","n_1024.bin","n_16.bin"];

function C(o){Q.push(o);return o}
function LB(x,y,w,h){var o=C(create_label(0,x,y,w,h));set_label_font(o,F);set_label_content_align(o,3);set_label_text(o,"");return o}
function IM(n,x,y){return C(create_img(0,n,x,y))}
function EL(o,cb){try{addEvent(o,E,cb)}catch(e){}return o}
function ZN(n,x,y,cb){return EL(IM(n,x,y),cb)}
function FN(f,i){return function(){f(i)}}
function V(o,b){if(b)set_obj_display(o);else set_obj_hidden(o)}
function T(o,s,c){set_label_text(o,""+s);set_label_color(o,c==null?W:c)}
function DT(o,s){s=""+s;var h=s.charAt(0),c=W;if(h=="~"){c=G;s=s.slice(1)}else if(h=="^"){c=M;s=s.slice(1)}else if(h=="!"){c=A;s=s.slice(1)}else if(h=="?"){c=O;s=s.slice(1)}T(o,s,c)}
function SH(a,b,m){var i;for(i=a;i<b;i++)V(Q[i],m)}
function CL(){var i;for(i=0;i<28;i++)V(Q[i],0);for(i=29;i<60;i++)V(Q[i],0)}
function P2(n){return n<10?"0"+n:""+n}
function NOW(){try{return new Date()}catch(e){return null}}
function CUT(s,n){s=""+s;return s.length>n?s.slice(0,n):s}
function PM2(n,p){var m=Math.ceil(n/p);return m<1?1:m}
function CLP(v,a,b){return v<a?a:v>b?b:v}
function LNS(t){var a=(""+t).replace(/\r/g,"").split("\n"),o=[],i,s;for(i=0;i<a.length;i++){s=a[i];while(s.length>30){o.push(s.slice(0,30));s=s.slice(30)}o.push(s)}return o}
function B32(s){var X="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",o="",b=0,v=0,i;for(i=0;i<s.length;i++){v=(v<<8)|(s.charCodeAt(i)&255);b+=8;while(b>=5){o+=X.charAt((v>>>(b-5))&31);b-=5}}if(b>0)o+=X.charAt((v<<(5-b))&31);return o}
function QO(r){if(OB.length>=12)return 0;OB.push(r);return 1}
function CLN(s){return CUT((""+s).replace(/[^\x20-\x7E]/g," ").replace(/;/g,","),160)}
function CODE(){return B32(OB.join(";"))}
function CLK(){var d=NOW();return d?P2(d.getHours())+":"+P2(d.getMinutes()):"--:--"}
function NL(){return GN[NS]||[]}
function NK(){var a=NL(),o=[],i;for(i=0;i<a.length;i++)if(a[i][1]==NF)o.push(a[i]);return o}
function NF2(id){var a=NL(),i;for(i=0;i<a.length;i++)if(a[i][0]==id)return a[i];return null}
function NPA(id){var x=NF2(id);return x?x[1]:-1}
function PATH(){var p=NF,o=[],i,g;for(i=0;i<8&&p!=-1;i++){g=NF2(p);if(!g)break;o.unshift(g[3]);p=g[1]}return o.join("/")}
function TL2(){var a=["ALL"],i,j,f,t=GT||[];for(i=0;i<t.length;i++){f=0;for(j=0;j<a.length;j++)if(a[j]==t[i][1])f=1;if(!f)a.push(t[i][1])}return a}
function TI2(){var a=[],i,t=GT||[];for(i=0;i<t.length;i++)if(TF==0||t[i][1]==TL[TF])a.push(i);return a}
function UNTIL(ev){var d=NOW();if(!d||!ev.length)return ev.length+" EVENTS";var t=ev[0][0].split(":"),h=+t[0],m=+t[1],c=d.getHours()*60+d.getMinutes(),x=h*60+m-c;if(x>0)return "NEXT "+t[0]+" IN "+Math.floor(x/60)+"H"+(x%60)+"M";return "DONE TODAY"}
