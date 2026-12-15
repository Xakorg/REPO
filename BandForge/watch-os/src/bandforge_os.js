/*
 * bandforge_os.js -- BDFOS launcher source.
 *
 * Hard rules for the Mi Band 8 (Ambiq Apollo4 / Vela / LVGL):
 *  - 34 pre-allocated objects only (stock watchface uses 23; heap budget
 *    enforced by verify/cstring audits). Every screen
 *    reuses the same six-row label pool plus the header and button pool, and
 *    never allocates a widget tree per applet.
 *  - addEvent() ONLY on create_img objects, never on create_label: the stock
 *    watchface and clicker20 attach events exclusively to images, and a
 *    label event faults Vela natively at INIT (uncatchable by JS try/catch),
 *    rebooting the band on launch. Labels are text-only; every tappable
 *    row/button gets a transparent R_67.bin (42x42) image hitbox instead.
 *  - every source line is printable ASCII; the packer turns this into a
 *    Base85 string that must survive a C-string loader (no NUL, no quote,
 *    no backslash in the encoded alphabet).
 *  - the seven JSON markers stay in one declaration line and are followed by
 *    [] so the Android patcher can splice data payloads in.
 */
var F=4163,E=[7],W=0xFFFFFF,G=0x8FA3B8,A=0x10B981,M=0x34D399,O=0xF59E0B,R=0xEF4444;
var GA=/*BANDFORGE_GMAIL_JSON*/[],GC=/*BANDFORGE_CHAT_JSON*/[],GT=/*BANDFORGE_TASKS_JSON*/[],GN=/*BANDFORGE_NOTES_JSON*/[],GK=/*BANDFORGE_CAL_JSON*/[],GM=/*BANDFORGE_MUSIC_JSON*/[],GD=/*BANDFORGE_DRAFT_JSON*/[];

/* pool indices: 0 bg, 1 clock, 2 title, 3 status, 4..9 rows (text only),
 * 10 back, 11 menu label, 12 action label, 13 prev, 14 next, 15..26 draw (12)
 * grid, 31..36 row hitboxes, 37 menu hitbox, 38 action hitbox */
var Q=[],VW=[],S=0,TP=0,PG=0,NP=1,PM=0,PP=0,PS=null;
var CW=0,CD=0,MI=0,MP=0,PR=0,HV=8,SV=12,RT=0,SP=0;
var PAD=[],PT=0,NW=0,PA=3,PX="",ID="",BT="",BS="",BD=[],BR=2;
var NS=0,NF=-1,TL=["ALL"],TF=0,DI=0;
var SK=[],SD=1,SS=0,SG=0,HI=0,G4=[],GS=0,FY=3,FP=2,FX=9,FS=0,FH=0,FT=0;
var PSH=0,PGO=0,PRS="",OB=[],TK=0,TI="",ST="",TODAY="",ED=0,LC="";

function C(o){Q.push(o);VW.push(1);return o}
function LB(x,y,w,h){var o=C(create_label(0,x,y,w,h));set_label_font(o,F);set_label_content_align(o,3);set_label_text(o,"");return o}
function IM(n,x,y){return C(create_img(0,n,x,y))}
function EL(o,cb){try{addEvent(o,E,cb)}catch(e){}return o}
function FN(f,i){return function(){f(i)}}
function V(i,b){if(!Q[i])return;b=b?1:0;if(VW[i]==b)return;VW[i]=b;if(b)set_obj_display(Q[i]);else set_obj_hidden(Q[i])}
function T(i,s,c){set_label_text(Q[i],""+s);set_label_color(Q[i],c==null?W:c)}
function DT(i,s){s=""+s;var h=s.charAt(0),c=W;if(h=="~"){c=G;s=s.slice(1)}else if(h=="^"){c=M;s=s.slice(1)}else if(h=="!"){c=A;s=s.slice(1)}else if(h=="?"){c=O;s=s.slice(1)}T(i,s,c)}
function CLK(){var d=NOW();return d?P2(d.getHours())+":"+P2(d.getMinutes()):"--:--"}
function P2(n){return n<10?"0"+n:""+n}
function NOW(){try{return new Date()}catch(e){return null}}
function CUT(s,n){s=""+s;return s.length>n?s.slice(0,n):s}
function CLP(v,a,b){return v<a?a:v>b?b:v}
function PM2(n,p){var m=Math.ceil(n/p);return m<1?1:m}
function LNS(t){var a=(""+t).replace(/\r/g,"").split("\n"),o=[],i,s;for(i=0;i<a.length;i++){s=a[i];while(s.length>30){o.push(s.slice(0,30));s=s.slice(30)}o.push(s)}return o}
function B32(s){var X="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",o="",b=0,v=0,i;for(i=0;i<s.length;i++){v=(v<<8)|(s.charCodeAt(i)&255);b+=8;while(b>=5){o+=X.charAt((v>>>(b-5))&31);b-=5}}if(b>0)o+=X.charAt((v<<(5-b))&31);return o}
function CLN(s){return CUT((""+s).replace(/[^\x20-\x7E]/g," ").replace(/;/g,","),150)}
function QO(r){if(OB.length>=12)return 0;OB.push(r);return 1}
function CODE(){return B32(OB.join(";"))}

function NL(){var a=GN[NS]||[];return a}
function NF2(id){var a=NL(),i;for(i=0;i<a.length;i++)if(a[i][0]==id)return a[i];return null}
function NK(){var a=NL(),o=[],i;for(i=0;i<a.length;i++)if(a[i][1]==NF)o.push(a[i]);return o}
function PATH(){var p=NF,o=[],i,g;for(i=0;i<8&&p!=-1;i++){g=NF2(p);if(!g)break;o.unshift(g[3]);p=g[1]==-1?-1:g[1]}return o.join("/")}
function TL2(){var a=["ALL"],i,j,f,t=GT||[];for(i=0;i<t.length;i++){f=0;for(j=0;j<a.length;j++)if(a[j]==t[i][1])f=1;if(!f)a.push(t[i][1])}return a}
function TI2(){var a=[],i,t=GT||[];for(i=0;i<t.length;i++)if(TF==0||t[i][1]==TL[TF])a.push(i);return a}
function UNTIL(ev){var d=NOW();if(!d||!ev.length)return ev.length+" EVENTS";var t=(""+ev[0][0]).split(":"),h=+t[0],m=+t[1],c=d.getHours()*60+d.getMinutes(),x=h*60+m-c;if(x>0)return "NEXT "+t[0]+" IN "+Math.floor(x/60)+"H"+(x%60)+"M";return "DONE TODAY"}
function GRIDK(i){return SK[i]==2?"#":SK[i]==1?"o":SK[i]==3?"*":"."}
function LINE6(off){var r="",i;for(i=0;i<6;i++){r+=GRIDK(off+i);if(i<5)r+=" "}return r}

/* ---------------- screen text (shared pool) ---------------- */

function SCREEN(){
 var a=[null,null,null,null,null,null],i,k,m,z,t,d,ev,nk,n,r,ix,wk,code;
 TI="";ST="";NP=1;var AL="",ML="";
 if(PM==1){TI="NOTES";a[0]="NEW NOTE";a[1]="NEW FOLDER";a[2]=PS?"DELETE ITEM":"CANCEL";a[3]=NS?"GNOTES":"OFFLINE";a[4]="CLOSE";return {a:a,AL:AL,ML:ML}}
 if(PM==4){TI="DELETE";a[0]="CONFIRM DELETE";a[1]="CANCEL";return {a:a,AL:AL,ML:ML}}
 if(PM==2){TI="MENU";a[0]="TARGET "+["LG","ATV","PC"][RT];a[1]="PLAY";a[2]="VOL +";a[3]="VOL -";a[4]="HOME";a[5]="CLOSE";return {a:a,AL:AL,ML:ML}}
 if(PM==3){TI="DIRECTION";a[0]="UP";a[1]="DOWN";a[2]="LEFT";a[3]="RIGHT";a[4]="RESTART";a[5]="CLOSE";return {a:a,AL:AL,ML:ML}}

 if(S==0){
  if(TP==0){a[0]="GMAIL";a[1]="CHAT";a[2]="TASKS";a[3]="NOTES";a[4]="CALENDAR";a[5]="MUSIC"}
  else{a[0]="REMOTE";a[1]="ARCADE";a[2]="SYNC"}
  TI="BANDFORGE OS";NP=2;
  ST="PAGE "+(TP+1)+"/2"+(OB.length?"  OUTBOX "+OB.length:"");
  AL="SYNC";return {a:a,AL:AL,ML:ML};
 }
 if(S==1){
  z=GA||[];m=PM2(z.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<z.length)a[i]="~"+CUT(z[k][1],10)+" - "+CUT(z[k][2],15)}
  TI="GMAIL";ST="PAGE "+(PG+1)+"/"+m+"  "+z.length+" MAIL";
  if(!z.length)ST="NO MAIL - SYNC PHONE";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==2){
  m=PM2(BD.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<BD.length)a[i]=BD[k]}
  TI=CUT(BT,18);ST=CUT(BS,16)+"  "+(PG+1)+"/"+m;AL="REPLY";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==3){
  a[0]="TO: "+CUT(BT,22);
  a[1]=GD.length?"DRAFT: "+CUT(GD[DI],20):"NO TYPED DRAFT";
  a[2]="CYCLE DRAFT";a[3]="SEND NOW";a[4]="SCRIBBLE PAD";a[5]="CANCEL";
  TI="REPLY";ST="SEND OR DRAW";AL="SEND";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==4){
  TI=NW?"NEW NOTE":"SCRIBBLE";ST="PAD "+PAD.length+" PTS - TAP GRID";AL="SEND";ML="CLEAR";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==5){
  a[0]="G CHAT";a[1]="DISCORD";TI="CHAT";ST="PICK A FEED";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==6){
  z=(GC[PP]||[]);m=PM2(z.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<z.length)a[i]=CUT(z[k][1],11)+" / "+CUT(z[k][2],12)}
  TI=PP?"DISCORD":"G CHAT";ST="PAGE "+(PG+1)+"/"+m+"  "+z.length+" THREADS";
  if(!z.length)ST="NO CHAT - SYNC PHONE";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==7){
  m=PM2(BD.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<BD.length)a[i]=BD[k]}
  TI=CUT(BT,18);ST=CUT(BS,16)+"  "+(PG+1)+"/"+m;AL="REPLY";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==8){
  TL=TL2();TF=CLP(TF,0,TL.length-1);ix=TI2();m=PM2(ix.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<ix.length){t=GT[ix[k]];a[i]=(t[4]=="1"?"^[x] ":"[ ] ")+CUT(t[2],16)+(t[3]?" ?"+CUT(t[3],5):"")}}
  TI="TASKS";ST=TL[TF]+"  "+ix.length+"  PAGE "+(PG+1)+"/"+m;ML="FILTER";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==9){
  nk=NK();m=PM2(nk.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<nk.length){n=nk[k];a[i]=(n[2]=="F"?"^[D] ":"[N] ")+CUT(n[3],18)}}
  TI="NOTES";ST=(NS?"OFFLINE ":"GNOTES ")+(PATH()||"ROOT")+"  "+nk.length;ML="OPTIONS";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==10){
  m=PM2(BD.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<BD.length)a[i]=BD[k]}
  TI=CUT(BT,18);ST=CUT(BS,16)+"  "+(PG+1)+"/"+m;ML="OPTIONS";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==11){
  m=Math.ceil(GK.length/7)||1;NP=PM2(m,6);PG=CLP(PG,0,NP-1);
  for(i=0;i<6;i++){k=PG*6+i;if(k<m){d=GK[k*7];a[i]="WEEK "+(k+1)+"  "+CUT(d?d[1]:"",8)}}
  TI="CALENDAR";ST="PICK A WEEK  "+m+" WKS";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==12){
  wk=GK.slice(CW*7,CW*7+7);CD=CLP(CD,0,1);NP=2;
  for(i=0;i<6;i++){k=CD*6+i;if(k<wk.length){d=wk[k];a[i]=(d[0]==TODAY?"!":"~")+CUT(d[1],10)+" ("+((d[2]&&d[2].length)||0)+")"}}
  TI="WEEK "+(CW+1);ST="PAGE "+(CD+1)+"/2  "+wk.length+" DAYS";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==13){
  ev=BD;m=PM2(ev.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<ev.length)a[i]=ev[k]}
  TI=CUT(BT,18);ST=BS;
  return {a:a,AL:AL,ML:ML};
 }
 if(S==14){
  t=GM.length?GM[MI]||["",""]:["",""];
  a[0]=MP?"PAUSE":"PLAY";a[1]="NEXT TRACK";a[2]="PREV TRACK";a[3]="VOL +  "+HV;a[4]="VOL -  "+SV;a[5]="TARGET  "+["LG","ATV","PC"][RT];
  TI=CUT(t[0]||"MUSIC",20);ST=GM.length?CUT(t[1],12)+"  "+Math.floor(PR)+"%":"NO MUSIC DATA";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==15){
  a[0]="UP";a[1]="DOWN";a[2]="LEFT";a[3]="RIGHT";a[4]="HOME";a[5]="PLAY";
  TI="REMOTE";ST="TARGET "+["LG","ATV","PC"][RT]+"  QUEUED "+OB.length;ML="TARGET";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==16){
  a[0]="SNAKE";a[1]="2048";a[2]="FLAPPY";a[3]="PENALTY";a[4]="HIGH "+HI;a[5]="BACK";
  TI="ARCADE";ST="4 GAMES  HIGH "+HI;
  return {a:a,AL:AL,ML:ML};
 }
 if(S==17){
  for(i=0;i<6;i++)a[i]=LINE6(i*6);
  TI="SNAKE";ST=SG?"GAME OVER  "+SS:"SCORE "+SS+"  HIGH "+HI;AL="RESTART";ML="DIR";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==18){
  for(i=0;i<4;i++){r="";for(k=0;k<4;k++){r+=(G4[i*4+k]||".");if(k<3)r+=" "}a[i]=r}
  a[4]="SCORE "+GS;a[5]="MENU = MOVE";TI="2048";ST="SCORE "+GS+"  HIGH "+HI;AL="RESTART";ML="MOVE";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==19){
  for(k=0;k<6;k++){r="";for(i=0;i<10;i++){r+=(i==2&&k==FY)?"O":(i==FX&&(k<FP||k>FP+1))?"|":" "}a[k]=r}
  TI="FLAPPY";ST=FT?"GAME OVER  "+FS:"SCORE "+FS+"  HIGH "+FH;AL="FLAP";ML="DIR";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==20){
  a[0]="SHOT "+Math.min(PSH+1,5)+"/5";a[1]="GOALS "+PGO;a[2]=PRS||"PICK A CORNER";
  a[3]="LEFT";a[4]="CENTER";a[5]="RIGHT";
  TI="PENALTY";ST=PSH>=5?"RESET TO PLAY AGAIN":"TAP A CORNER";AL="RESET";
  return {a:a,AL:AL,ML:ML};
 }
 if(S==21){
  code=CODE();m=PM2(code.length,30);SP=CLP(SP,0,m-1);NP=m;
  a[0]="OUTBOX "+OB.length+"/12";
  for(i=1;i<6;i++)a[i]=code.slice(SP*30+(i-1)*6,SP*30+i*6)||"";
  TI="SYNC";ST="BASE32 - COPY TO APP  "+(SP+1)+"/"+m;AL="CLEAR";
  return {a:a,AL:AL,ML:ML};
 }
 return {a:a,AL:AL,ML:ML};
}

function D(){
 var r=SCREEN(),a=r.a,i;
 for(i=0;i<39;i++)V(i,0);
 V(0,1);V(1,1);V(2,1);V(3,1);V(10,1);
 for(i=0;i<6;i++){if(a[i]!=null){V(4+i,1);DT(4+i,a[i]);if(S!=4)V(31+i,1)}}
 if(S==4)for(i=0;i<12;i++){V(15+i,1);set_img_src(Q[15+i],PH(i)?"n_2.bin":"R_67.bin")}
 if(r.AL!=""||r.ML!=""){V(11,1);T(11,CUT(r.ML&&r.AL?r.ML+"  "+r.AL:(r.ML||r.AL),28));if(r.AL!="")V(38,1);if(r.ML!="")V(37,1)}
 /* Q11 bottom bar shows MENU+ACTION combined; Q37/Q38 are its hitboxes */
 if(NP>1){V(13,1);V(14,1)}
 T(1,CLK());T(2,TI);T(3,ST,G);
}

/* ---------------- navigation ---------------- */
var PAR=[-1,0,1,2,2,0,5,6,0,0,9,0,11,12,0,0,0,16,16,16,16,0];
function TAB(i){NS=i;NF=-1;PG=0;D()}
function PGR(d){
 if(PM)return;
 if(S==0){TP=(TP+d+2)%2;D();return}
 if(S==12){CD=(CD+d+2)%2;D();return}
 if(S==21){SP=CLP(SP+d,0,PM2(CODE().length,30)-1);D();return}
 PG+=d;D()
}
function BACK(){
 if(PM){PM=0;D();return}
 if(S==4){S=PA;PAD=[];D();return}
 if(S==9&&NF!=-1){NF=NF2(NF)?NF2(NF)[1]:-1;PG=0;D();return}
 if(S==0){try{exit_game()}catch(e){}return}
 var p=PAR[S];if(S==3)p=BR;S=p;D()
}
function TILE(i){
 var k=TP*6+i;
 if(S==0){
  if(TP==0){if(k==0){S=1;PG=0} else if(k==1){S=5} else if(k==2){S=8;PG=0;TF=0} else if(k==3){S=9;NS=0;NF=-1;PG=0} else if(k==4){S=11;PG=0} else {S=14}}
  else{if(k==6){S=15} else if(k==7){S=16} else {S=21;SP=0}}
  D();return
 }
}
function ROW(i){
 var k=PG*6+i,z,t,ev,nk,n,m,r,ix,wk,d;
 if(PM){PMO(i);return}
 if(S==0){TILE(i);return}
 if(S==1){z=GA||[];if(k<z.length){ID=z[k][0];BT=z[k][1];BS=z[k][2];BD=LNS(z[k][4]||z[k][3]||"");PG=0;BR=2;S=2;D()}return}
 if(S==3){
  if(i==2){if(GD.length)DI=(DI+1)%GD.length;D()}
  else if(i==3)SDRAFT();
  else if(i==4){NW=0;PX=ID;PA=3;PAD=[];PT=0;S=4;D()}
  else if(i==5){S=BR;D()}
  return
 }
 if(S==5){PP=i<1?0:1;PG=0;S=6;D();return}
 if(S==6){z=GC[PP]||[];if(k<z.length){ID=(PP?"dc:":"gc:")+z[k][0];BT=z[k][1];BS=z[k][2];BD=LNS(z[k][3]||"");PG=0;BR=7;S=7;D()}return}
 if(S==8){ix=TI2();if(k<ix.length){t=GT[ix[k]];t[4]=t[4]=="1"?"0":"1";QO((t[4]=="1"?"T.":"U.")+t[0]);D()}return}
 if(S==9){nk=NK();n=nk[k];if(n){if(n[2]=="F"){NF=n[0];PG=0;D()}else{BTH(n);}}return}
 if(S==11){if(k<Math.ceil(GK.length/7)){CW=k;CD=0;S=12;D()}return}
 if(S==12){wk=GK.slice(CW*7,CW*7+7);d=wk[CD*6+i];if(d){var e=d[2]||[];BD=[];for(k=0;k<e.length;k++)BD.push(CUT(e[k][0]+" "+e[k][1]+(e[k][2]?" @"+e[k][2]:""),30));BT=d[1];BS=UNTIL(e);S=13;PG=0;D()}return}
 if(S==13){return}
 if(S==14){
  if(i==0){MP=MP?0:1;QO(MP?"M.PLAY":"M.PAUSE")}
  else if(i==1){MI=(MI+1)%Math.max(1,GM.length);PR=0;QO("M.NEXT")}
  else if(i==2){MI=(MI+Math.max(1,GM.length)-1)%Math.max(1,GM.length);PR=0;QO("M.PREV")}
  else if(i==3){HV=(HV+1)%16;QO("M.HPV."+HV)}
  else if(i==4){SV=(SV+1)%16;QO("M.SPV."+SV)}
  else{RT=(RT+1)%3;QO("C."+["LG","ATV","PC"][RT]+".PAIR")}
  D();return
 }
 if(S==15){QO("C."+["LG","ATV","PC"][RT]+"."+["UP","DOWN","LEFT","RIGHT","HOME","PLAY"][i]);D();return}
 if(S==16){
  if(i==0){S=17;SNI();D()}
  else if(i==1){S=18;N4();D()}
  else if(i==2){S=19;FI();D()}
  else if(i==3){S=20;PI();D()}
  else if(i==5){S=0;D()}
  return
 }
 if(S==17){return}
 if(S==18){return}
 if(S==19){FLAP();return}
 if(S==20){if(i>=3)SHOT(i-3);return}
 if(S==21){return}
}
function BTH(n){PS=n;BT=n[3];BS=PATH()||"NOTE";BD=LNS(n[4]||"");PG=0;S=10;D()}
function ACT(){
 if(PM){PM=0;D();return}
 if(S==0){S=21;SP=0;D()}
 else if(S==2||S==7){S=3;DI=0;D()}
 else if(S==3)SDRAFT();
 else if(S==4)SPAD();
 else if(S==14){MP=MP?0:1;QO(MP?"M.PLAY":"M.PAUSE");D()}
 else if(S==17){SNI();D()}
 else if(S==18){N4();D()}
 else if(S==19){FLAP()}
 else if(S==20){PI();D()}
 else if(S==21){OB=[];SP=0;D()}
}
function MENU(){
 if(PM){PM=0;D();return}
 if(S==4){PAD=[];PT=0;D()}
 else if(S==8){TL=TL2();TF=(TF+1)%TL.length;PG=0;D()}
 else if(S==9){PM=1;PS=null;PP=0;D()}
 else if(S==10){PM=1;PP=0;D()}
 else if(S==14){PM=2;D()}
 else if(S==15){RT=(RT+1)%3;QO("C."+["LG","ATV","PC"][RT]+".PAIR");D()}
 else if(S==17||S==18){PM=3;D()}
 else if(S==19||S==20){S=16;D()}
}
function PMO(i){
 if(PM==1){
  if(i==0){PM=0;NW=1;PX="";PAD=[];PT=0;PA=9;S=4;D()}
  else if(i==1){var a=NL(),n=1,id="f"+n;while(NF2(id)){n++;id="f"+n}a.push([id,NF==-1?-1:NF,"F","NEW"+n,""]);QO("F."+NF+".NEW"+n);PM=0;D()}
  else if(i==2&&PS){PM=4;D()}
  else if(i==3){NS=NS?0:1;NF=-1;PG=0;PS=null;PM=0;D()}
  else{PM=0;PS=null;D()}
  return
 }
 if(PM==4){
  if(i==0){DEL(PS);PS=null;PM=0;PG=0;S=9;D()}else{PM=0;D()}
  return
 }
 if(PM==2){
  if(i==0){RT=(RT+1)%3;D()}
  else if(i==1){MP=MP?0:1;QO(MP?"M.PLAY":"M.PAUSE");PM=0;D()}
  else if(i==2){HV=(HV+1)%16;QO("M.HPV."+HV);PM=0;D()}
  else if(i==3){SV=(SV+1)%16;QO("M.SPV."+SV);PM=0;D()}
  else if(i==4){QO("C."+["LG","ATV","PC"][RT]+".HOME");PM=0;D()}
  else{PM=0;D()}
  return
 }
 if(PM==3){
  if(i<4){if(S==17)SD=i;else if(S==18)M4(i);PM=0;D()}
  else if(i==4){if(S==17)SNI();else N4();PM=0;D()}
  else{PM=0;D()}
 }
}
function M4(d){var i,j,x,y,a,ch=0;for(i=0;i<4;i++){a=[];for(j=0;j<4;j++){x=d<2?i:(d==2?j:3-j);y=d<2?(d==0?j:3-j):i;if(G4[y*4+x])a.push(G4[y*4+x])}for(j=0;j<a.length-1;j++)if(a[j]==a[j+1]){a[j]*=2;GS+=a[j];if(GS>HI)HI=GS;a.splice(j+1,1)}while(a.length<4)a.push(0);for(j=0;j<4;j++){x=d<2?i:(d==2?j:3-j);y=d<2?(d==0?j:3-j):i;if(G4[y*4+x]!=a[j]){G4[y*4+x]=a[j];ch=1}}}if(ch)AD()}
function AD(){var e=[],i;for(i=0;i<16;i++)if(!G4[i])e.push(i);if(e.length)G4[e[Math.floor(Math.random()*e.length)]]=Math.random()<.9?2:4}
function N4(){var i;G4=[];for(i=0;i<16;i++)G4[i]=0;GS=0;AD();AD()}
function SNI(){var i;SK=[];for(i=0;i<36;i++)SK[i]=0;SK[14]=2;SK[17]=3;SG=0;SS=0;SD=1}
function SNK(){
 if(SG||S!=17)return;
 var h=0,i;for(i=0;i<36;i++)if(SK[i]==2)h=i;
 var x=h%6,y=(h/6)|0,dx=[0,0,-1,1][SD],dy=[-1,1,0,0][SD],nx=x+dx,ny=y+dy;
 if(nx<0||ny<0||nx>5||ny>5||SK[ny*6+nx]==1){SG=1;if(SS>HI)HI=SS;D();return}
 var n=ny*6+nx;
 if(SK[n]==3){SS++;var f=-1,k;for(k=0;k<36;k++)if(SK[k]==0&&Math.random()<.3){f=k;break}if(f<0)for(k=0;k<36;k++)if(SK[k]==0){f=k;break}if(f>=0)SK[f]=3}
 else{for(i=0;i<36;i++)if(SK[i]==1){SK[i]=0;break}}
 SK[n]=2;for(i=0;i<36;i++)if(SK[i]==2&&i!=n)SK[i]=1;
 D()
}
function FI(){FY=3;FP=2;FX=9;FS=0;FT=0}
function FLAP(){if(FT)return;FY-=2;if(FY<0)FY=0;D()}
function FTK(){
 if(FT||S!=19)return;
 FX--;if(FX<0){FS++;if(FS>FH)FH=FS;FX=9;FP=Math.floor(Math.random()*4)}
 FY++;var hit=FY>5;if(FX==2&&(FY<FP||FY>FP+1))hit=1;
 if(hit){FT=1;if(FS>FH)FH=FS}
 D()
}
function PI(){PSH=0;PGO=0;PRS=""}
function SHOT(c){if(PSH>=5)return;if(c==Math.floor(Math.random()*3))PRS="SAVED";else{PGO++;PRS="GOAL"}PSH++;if(PSH>=5)PRS=PGO+"/5 "+(PGO>=3?"WIN":"TRY AGAIN");D()}
function TICK(){
 TK++;var c=CLK();if(c!=LC){LC=c;T(1,c)}
 if(S==14&&MP){PR+=3;if(PR>=100){PR=0;MI=(MI+1)%Math.max(1,GM.length)}D()}
 if(S==17&&TK%2==0)SNK();
 if(S==19&&TK%2==0)FTK();
}
function PH(i){var k;for(k=0;k<PAD.length;k++)if(PAD[k][0]==i)return 1;return 0}
function PADT(i){
 if(S==4){if(PAD.length<24){var d=NOW(),t=d?d.getTime():0;PAD.push([i,PT?CLP(t-PT,0,1295):0]);PT=t;D()}return}
}
function DEL(it){
 if(!it)return;
 var a=NL(),ids=[it[0]],i,k;
 for(i=0;i<ids.length;i++)for(k=0;k<a.length;k++)if(a[k][1]==ids[i])ids.push(a[k][0]);
 for(k=a.length-1;k>=0;k--)if(ids.indexOf(a[k][0])>=0)a.splice(k,1);
 QO("D."+it[0])
}
function SDRAFT(){
 if(!GD.length){D();T(3,"NO TYPED DRAFT",R);return}
 QO("R."+ID+"."+CLN(GD[DI]));S=BR;D();T(3,"QUEUED "+OB.length,E)
}
function PE(){var s="",i,p,d;for(i=0;i<PAD.length;i++){p=PAD[i];d=p[1];s+=p[0].toString(36)+(d<36?"0":"")+d.toString(36)}return s}
function SPAD(){
 if(!PAD.length){D();T(3,"TAP THE GRID FIRST",R);return}
 var e=PE(),d=NOW(),id="w"+Math.floor((d?d.getTime():0)/1000),a=NL(),n=a.length+1;
 if(NW){a.push([id,NF==-1?-1:NF,"N","WATCH "+n,e]);QO("N.NOTE "+n+".#"+e);NW=0}
 else QO("R."+PX+".#"+e);
 PAD=[];S=NW?9:PA;D();T(3,"QUEUED "+OB.length,E)
}

function INIT(){
 Q[0]=IM("bg.bin",0,0);
 Q[1]=LB(44,2,104,30);
 Q[2]=LB(4,38,184,30);
 Q[3]=LB(4,70,184,22);
 var i;
 for(i=0;i<6;i++){Q[4+i]=LB(4,100+i*38,184,34);Q[31+i]=EL(IM("R_67.bin",148,98+i*38),FN(ROW,i))}
 Q[10]=EL(IM("return.bin",4,420),BACK);
 Q[11]=LB(4,352,184,40);
 Q[12]=null;
  Q[37]=EL(IM("R_67.bin",20,351),MENU);
  Q[38]=EL(IM("R_67.bin",107,351),ACT);
 Q[13]=EL(IM("R_67.bin",0,0),function(){PGR(-1)});
 Q[14]=EL(IM("R_67.bin",150,0),function(){PGR(1)});
 for(i=0;i<12;i++)Q[15+i]=EL(IM("R_67.bin",3+(i%4)*47,100+((i/4)|0)*44),FN(PADT,i));
 if(!GA)GA=[];if(!GC||!GC.length)GC=[[],[]];if(!GN||!GN.length)GN=[[],[]];
 if(!GT)GT=[];if(!GK)GK=[];if(!GM)GM=[];if(!GD)GD=[];
 var d=NOW();TODAY=d?d.getFullYear()+"-"+P2(d.getMonth()+1)+"-"+P2(d.getDate()):"";
 N4();SNI();FI();PI();D();
 if(typeof setInterval=="function")setInterval(TICK,1000);
}
function MAIN(){try{INIT()}catch(e){try{T(3,"BOOT ERROR",R);V(3,1)}catch(x){}}}
MAIN();
