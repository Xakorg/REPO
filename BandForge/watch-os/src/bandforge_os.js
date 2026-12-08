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
var IC=["Info.bin","up.bin","down.bin","left.bin"],IC2=["right.bin","n_2.bin","n_2048.bin","n_16.bin"];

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
function ITEMS(){
 var a=[],i,k,m,t,d,d1,n,c,wk,ix,nk,z;
 TI=TT[S];ST="";
 if(S==0){TI="BANDFORGE OS";ST="PAGE "+(TP+1)+"/2"+(OB.length?"  OUTBOX "+OB.length:"");return TP?["CALENDAR","MUSIC","REMOTE","ARCADE"]:["GMAIL","CHAT","TASKS","NOTES"]}
 if(S==1||S==6){
  z=S==1?GA:(GC[CP]||[]);
  m=PM2(z.length,4);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<4;i++){k=PG*4+i;if(k<z.length)a[i]=S==1?CUT(z[k][1],9)+" - "+CUT(z[k][2],17):CUT(z[k][1],11)+" / "+CUT(z[k][3],14)}
  ST="PAGE "+(PG+1)+"/"+m+"  "+z.length+(S==1?" MAIL":" THREADS");
  if(!z.length)ST=S==1?"NO MAIL - SYNC PHONE":"NO CHAT - SYNC PHONE";
  return a;
 }
 if(S==2||S==7||S==10||S==13){
  m=PM2(BD.length,6);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<6;i++){k=PG*6+i;if(k<BD.length)a[i]=CUT(BD[k],32)}
  if(S==10)TI="NOTE";else if(S==13){ST=BS;return a}else TI=CUT(BT,18);
  ST=(m>1?(PG+1)+"/"+m+"  ":"")+CUT(BS,16);
  return a;
 }
 if(S==3){
  a[0]="TO: "+CUT(BT,24);
  a[1]=GD.length?"DRAFT: "+CUT(GD[DI],24):"NO TYPED DRAFT";
  a[2]=GD.length>1?"TAP ROW 3 TO CYCLE":"MENU = SCRIBBLE PAD";
  ST="SEND OR DRAW";return a;
 }
 if(S==4){ST=PAD.length?PAD.length+" POINTS - SEND":"TAP THE 4X4 GRID";return a}
 if(S==5){ST="SEPARATE FEEDS - PICK ONE";return["G CHAT","DISCORD"]}
 if(S==8){
  TL=TL2();TF=CLP(TF,0,TL.length-1);ix=TI2();m=PM2(ix.length,4);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<4;i++){k=PG*4+i;if(k<ix.length){t=GT[ix[k]];a[i]=(t[4]=="1"?"~":"")+"["+(t[4]=="1"?"x":" ")+"] "+CUT(t[2],16)+(t[3]?" "+CUT(t[3],6):"")}}
  TI="TASKS";ST=TL[TF]+"  "+ix.length+"  PAGE "+(PG+1)+"/"+m;return a;
 }
 if(S==9){
  nk=NK();m=PM2(nk.length,4);PG=CLP(PG,0,m-1);NP=m;
  for(i=0;i<4;i++){k=PG*4+i;if(k<nk.length){n=nk[k];a[i]=(n[2]=="F"?"^[D] ":"[N] ")+CUT(n[3],20)}}
  TI="NOTES";ST=(ED?"EDIT MODE":(PATH()||"ROOT"))+"  "+nk.length;return a;
 }
 if(S==11){
  m=Math.ceil(GK.length/7)||1;NP=PM2(m,4);PG=CLP(PG,0,NP-1);
  for(i=0;i<4;i++){k=PG*4+i;if(k<m){d=GK[k*7];d1=GK[k*7+6]||d;a[i]="WEEK "+(k+1)+"  "+CUT(d?d[1]:"",7)+" - "+CUT(d1?d1[1]:"",7)}}
  ST="PICK A WEEK  "+m+" WKS";return a;
 }
 if(S==12){
  wk=GK.slice(CW*7,CW*7+7);CD=CLP(CD,0,1);NP=2;
  for(i=0;i<4;i++){k=CD*4+i;if(k<wk.length){d=wk[k];a[i]=(d[0]==TODAY?"!":"")+d[1]+" ("+(d[2]?d[2].length:0)+")"}}
  ST="PAGE "+(CD+1)+"/2  "+wk.length+" DAYS";return a;
 }
 if(S==14){
  a[0]=MP?"PAUSE":"PLAY";a[1]="NEXT TRACK";a[2]="HEADPHONES  "+HV;a[3]="SPEAKER  "+SV;
  if(GM.length){t=GM[MI]||["",""];TI=CUT(t[0],20);ST=CUT(t[1],12)+"  "+Math.floor(PR)+"%"}
  else{TI="MUSIC";ST="NO MUSIC DATA"}
  return a;
 }
 if(S==15){ST="QUEUED "+OB.length+"/12"+(BS?"  "+BS:"");return["UP","DOWN","LEFT","RIGHT"]}
 if(S==16){ST="4 GAMES  HIGH "+HI;return["SNAKE","2048","FLAPPY","PENALTY"]}
 if(S==21){
  c=CODE();m=PM2(c.length,36);SP=CLP(SP,0,m-1);NP=m;
  a[0]="OUTBOX "+OB.length+"/12";a[1]=c.slice(SP*36,SP*36+18)||"NO CODE";a[2]=c.slice(SP*36+18,SP*36+36)||"QUEUE A REPLY";a[3]="PAGE "+(SP+1)+"/"+m;
  ST="BASE32 - COPY TO APP";return a;
 }
 return a;
}
function D(){
 var i,a=ITEMS(),k=KD[S];
 CL();SH(0,4,1);V(Q[29],1);
 if(S==0)for(i=0;i<4;i++)set_img_src(Q[32+i],TP?IC2[i]:IC[i]);
 if(S==5){set_img_src(Q[32],"Info.bin");set_img_src(Q[33],"n_32.bin")}
 if(S==16)for(i=0;i<4;i++)set_img_src(Q[32+i],["n_16.bin","n_2048.bin","n_2.bin","Info.bin"][i]);
 if(k&1){SH(8,12,1);for(i=0;i<4;i++)DT(Q[8+i],a[i]||"")}
 if(k&2||k&16){SH(12,18,1);for(i=0;i<6;i++)T(Q[12+i],a[i]||"",W)}
 if(k&4){SH(18,22,1);SH(40,56,1);for(i=0;i<4;i++)T(Q[18+i],GRID(i),A)}
 if(k&8){SH(4,8,1);for(i=0;i<4;i++)DT(Q[4+i],a[i]||"")}
 if(k&512){SH(32,36,1);if(S==5){V(Q[34],0);V(Q[35],0)}}
 if(k&1024)SH(40,56,1);
 if(k&32){V(Q[22],1);V(Q[30],1);T(Q[22],S==14?(MP?"PAUSE":"PLAY"):AL[S])}
 if(k&64){V(Q[23],1);V(Q[31],1);T(Q[23],"MENU")}
 if(k&128){SH(24,26,1);SH(56,58,1);T(Q[24],"GNOTES",NS?G:A);T(Q[25],"OFFLINE",NS?A:G)}
 if(k&256){SH(26,28,1);SH(58,60,1);T(Q[26],"^",M);T(Q[27],"v",M)}
 if(S==17)DS();else if(S==18)D2();else if(S==19)DF();else if(S==20)DP();
 T(Q[0],CLK());T(Q[1],"BAT --");T(Q[2],TI);T(Q[3],ST,G);
 if(PM)POPD();
}
function PH(i){var k;for(k=0;k<PAD.length;k++)if(PAD[k][0]==i)return 1;return 0}
function GRID(r){var s="",j;for(j=0;j<4;j++){s+=PH(r*4+j)?"#":".";if(j<3)s+=" "}return s}
function OM(k){var m=GA[k];if(!m)return;ID=m[0];BT=m[1];BS=m[2];BD=LNS(m[4]);PG=0;BR=2;S=2;D()}
function OC(k){var z=GC[CP]||[],m=z[k];if(!m)return;ID=(CP?"dc:":"gc:")+m[0];BT=m[1];BS=m[2];BD=LNS(m[3]);PG=0;BR=7;S=7;D()}
function ON(n){BT=n[3];BS=PATH()||"NOTE";BD=LNS(n[4]);PG=0;S=10;D()}
function ODAY(i){var wk=GK.slice(CW*7,CW*7+7),d=wk[i];if(!d)return;var ev=d[2]||[],j;BD=[];for(j=0;j<ev.length;j++)BD.push(CUT(ev[j][0]+" "+ev[j][1]+(ev[j][2]?" @"+ev[j][2]:""),32));BT=d[1];BS=UNTIL(ev);S=13;PG=0;D()}
function TAB(i){NS=i;NF=-1;PG=0;ED=0;D()}
function ROW(i){
 if(PM){PMO(i);return}
 var k=PG*4+i,t,ix,nk,n;
 if(S==1)OM(k);
 else if(S==6)OC(k);
 else if(S==8){ix=TI2();if(k<ix.length){t=GT[ix[k]];t[4]=t[4]=="1"?"0":"1";QO((t[4]=="1"?"T.":"U.")+t[0]);D()}}
 else if(S==9){nk=NK();n=nk[k];if(n){if(ED){PS=n;PM=1;PP=0;PD=0;D()}else if(n[2]=="F"){NF=n[0];PG=0;D()}else ON(n)}}
 else if(S==11){if(k<Math.ceil(GK.length/7)){CW=k;CD=0;S=12;D()}}
 else if(S==3&&i==2&&GD.length>1){DI=(DI+1)%GD.length;D()}
 else if(S==14){
  if(i==0){MP=MP?0:1;QO(MP?"M.PLAY":"M.PAUSE")}
  else if(i==1){MI=(MI+1)%Math.max(1,GM.length);PR=0;QO("M.NEXT")}
  else if(i==2){HV=(HV+1)%16;QO("M.HPV."+HV)}
  else{SV=(SV+1)%16;QO("M.SPV."+SV)}
  D()
 }
}
function TILE(i){
 var k=TP*4+i;
 if(S==0){
  if(k==0){S=1;PG=0;D()}
  else if(k==1){S=5;D()}
  else if(k==2){S=8;PG=0;D()}
  else if(k==3){S=9;NS=0;NF=-1;PG=0;ED=0;D()}
  else if(k==4){S=11;PG=0;D()}
  else if(k==5){S=14;D()}
  else if(k==6){S=15;D()}
  else{S=16;D()}
 }
 else if(S==5){CP=i;PG=0;S=6;D()}
 else if(S==12)ODAY(CD*4+i);
 else if(S==15)SC(["UP","DOWN","LEFT","RIGHT"][i]);
 else if(S==16){S=17+i;if(i==0)SI();else if(i==1)N4();else if(i==2)FI();else PI();D()}
}
function PADT(i){
 var r,c,dir;
 if(S==4){if(PAD.length<24){var d=NOW(),t=d?d.getTime():0;PAD.push([i,PT?CLP(t-PT,0,1295):0]);PT=t;D()}return}
 r=(i/4)|0;c=i%4;
 if(S==17){SD=r==0?0:r==3?1:c==0?2:3}
 else if(S==18){dir=r==0?0:r==3?1:c==0?2:3;M4(dir);D()}
 else if(S==20){SHOT(c==0?0:c==3?2:1);D()}
}
function ACT(){
 if(S==0){S=21;SP=0;D()}
 else if(S==2||S==7){S=3;DI=0;D()}
 else if(S==3)SDRAFT();
 else if(S==4)SPAD();
 else if(S==14){MP=MP?0:1;QO(MP?"M.PLAY":"M.PAUSE");D()}
 else if(S==15)SC("HOME");
 else if(S==17||S==18){if(S==17)SI();else N4();D()}
 else if(S==19)FLAP();
 else if(S==20){PI();D()}
 else if(S==21){OB=[];SP=0;D()}
 else if(S==9){PS=null;PM=1;PP=0;PD=0;D()}
}
function MENU(){
 if(S==8){TL=TL2();TF=(TF+1)%TL.length;PG=0;D()}
 else if(S==9){if(!ED){ED=1;D()}else{PS=null;PM=1;PP=0;PD=0;D()}}
 else if(S==3){NW=0;PX=ID;PA=3;PAD=[];PT=0;S=4;D()}
 else if(S==4){PAD=[];PT=0;D()}
 else if(S==14){MI=(MI+Math.max(1,GM.length)-1)%Math.max(1,GM.length);PR=0;QO("M.PREV");D()}
 else if(S==15){PM=2;PP=0;D()}
 else if(S>=17&&S<=20){S=16;D()}
}
function BACK(){
 if(PM){PM=0;PD=0;D();return}
 if(S==4){S=PA;PAD=[];D();return}
 if(S==9&&NF!=-1){NF=NPA(NF);PG=0;ED=0;D();return}
 if(S==0){try{exit_game()}catch(e){}return}
 var p=PAR[S];if(S==3)p=BR;S=p;D()
}
function PGR(d){
 if(S==0){TP=(TP+d+2)%2;D();return}
 if(S==12){CD=(CD+d+2)%2;D();return}
 if(S==15&&PM){PP=(PP+d+2)%2;D();return}
 if(S==21){SP+=d;D();return}
 PG+=d;D()
}
function SC(c){QO("C."+["LG","ATV","PC"][RT]+"."+c);BS=c;D();T(Q[3],"QUEUED "+OB.length,E)}
function POPD(){
 var i;
 for(i=0;i<4;i++)V(Q[8+i],0);
 SH(8,11,1);T(Q[2],"MENU");T(Q[3],"TAP AN OPTION",G);
 if(PM==1){
  if(PD){T(Q[8],"CONFIRM DELETE",R);T(Q[9],"CANCEL",G);T(Q[10],"",W)}
  else{T(Q[8],"NEW NOTE",A);T(Q[9],"NEW FOLDER",M);T(Q[10],PS?"DELETE ITEM":"CANCEL",PS?R:G)}
 }else{
  if(PP==0){T(Q[8],"TARGET",O);T(Q[9],"BACK",W);T(Q[10],"PLAY",W)}
  else{T(Q[8],"VOL +",W);T(Q[9],"VOL -",W);T(Q[10],"HOME",W)}
  T(Q[3],"PAGE "+(PP+1)+"/2",G);
 }
}
function PMO(i){
 if(PM==2){
  if(PP==0){if(i==0){RT=(RT+1)%3;PM=0;D();return}SC(i==1?"BACK":"PLAY")}
  else{if(i==0)SC("VOLUP");else if(i==1)SC("VOLDOWN");else SC("HOME")}
  PM=0;D();return;
 }
 if(PM==1){
  if(PD){if(i==0){DEL(PS);PS=null;PM=0;PD=0;D()}else{PD=0;D()}return}
  if(i==0){PM=0;ED=0;NW=1;PX="";PAD=[];PT=0;PA=9;S=4;D()}
  else if(i==1){var a=NL(),n=1,id="f"+n;while(NF2(id)){n++;id="f"+n}a.push([id,NF,"F","NEW"+n,""]);QO("F."+NF+".NEW"+n);PM=0;ED=0;D()}
  else if(i==2&&PS){PD=1;D()}
  else{PM=0;ED=0;PS=null;D()}
 }
}
function DEL(it){
 var a=NL(),ids=[it[0]],i,k;
 for(i=0;i<ids.length;i++)for(k=0;k<a.length;k++)if(a[k][1]==ids[i])ids.push(a[k][0]);
 for(k=a.length-1;k>=0;k--)if(ids.indexOf(a[k][0])>=0)a.splice(k,1);
 QO("D."+it[0])
}
function SDRAFT(){if(!GD.length){D();T(Q[3],"NO TYPED DRAFT",R);return}QO("R."+ID+"."+CLN(GD[DI]));S=BR;D();T(Q[3],"QUEUED "+OB.length,E)}
function PE(){var s="",i,p,d;for(i=0;i<PAD.length;i++){p=PAD[i];d=p[1];s+=p[0].toString(36)+(d<36?"0":"")+d.toString(36)}return s}
function SPAD(){
 if(!PAD.length){D();T(Q[3],"TAP THE GRID FIRST",R);return}
 var e=PE(),id="w"+Math.floor((NOW()?NOW().getTime():0)/1000),a=NL(),n=a.length+1;
 if(NW){a.push([id,NF,"N","WATCH "+n,e]);QO("N.NOTE "+n+".#"+e)}
 else QO("R."+PX+".#"+e);
 PAD=[];S=NW?9:PA;D();T(Q[3],"QUEUED "+OB.length,E)
}
function SI(){var i;SK=[];for(i=0;i<36;i++)SK[i]=0;SK[14]=2;SK[17]=3;SG=0;SS=0;SD=1}
function DS(){var i,j,r;for(j=0;j<6;j++){r="";for(i=0;i<6;i++){var v=SK[j*6+i];r+=v==2?"#":v==1?"o":v==3?"*":".";if(i<5)r+=" "}T(Q[12+j],r,A)}TI="SNAKE";ST=SG?"GAME OVER  "+SS:"SCORE "+SS+"  HIGH "+HI}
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
function N4(){var i;G4=[];for(i=0;i<16;i++)G4[i]=0;GS=0;AD();AD()}
function AD(){var e=[],i;for(i=0;i<16;i++)if(!G4[i])e.push(i);if(e.length)G4[e[Math.floor(Math.random()*e.length)]]=Math.random()<.9?2:4}
function D2(){var i,j,r,v;for(j=0;j<4;j++){r="";for(i=0;i<4;i++){v=G4[j*4+i];r+=v||".";if(i<3)r+=" "}T(Q[12+j],r,W)}TI="2048";ST="SCORE "+GS+"  HIGH "+HI}
function M4(d){
 var i,j,x,y,a,ch=0;
 for(i=0;i<4;i++){a=[];for(j=0;j<4;j++){x=d<2?i:(d==2?j:3-j);y=d<2?(d==0?j:3-j):i;if(G4[y*4+x])a.push(G4[y*4+x])}
  for(j=0;j<a.length-1;j++)if(a[j]==a[j+1]){a[j]*=2;GS+=a[j];if(GS>HI)HI=GS;a.splice(j+1,1)}
  while(a.length<4)a.push(0);
  for(j=0;j<4;j++){x=d<2?i:(d==2?j:3-j);y=d<2?(d==0?j:3-j):i;if(G4[y*4+x]!=a[j]){G4[y*4+x]=a[j];ch=1}}
 }
 if(ch)AD()
}
function FI(){FY=3;FP=2;FX=9;FT=0;FS=0}
function FLAP(){if(FT)return;FY-=2;if(FY<0)FY=0;D()}
function DF(){var i,j,r;for(j=0;j<6;j++){r="";for(i=0;i<10;i++){r+=(i==2&&j==FY)?"O":(i==FX&&(j<FP||j>FP+1))?"|":" "}T(Q[12+j],r,W)}TI="FLAPPY";ST=FT?"GAME OVER  "+FS:"SCORE "+FS+"  HIGH "+FH}
function FTK(){
 if(FT||S!=19)return;
 FX--;if(FX<0){FS++;if(FS>FH)FH=FS;FX=9;FP=Math.floor(Math.random()*4)}
 FY++;var hit=FY>5;if(FX==2&&(FY<FP||FY>FP+1))hit=1;
 if(hit){FT=1;if(FS>FH)FH=FS}
 D()
}
function PI(){PSH=0;PGO=0;PRS=""}
function SHOT(c){if(PSH>=5)return;if(c==Math.floor(Math.random()*3))PRS="SAVED";else{PGO++;PRS="GOAL"}PSH++;if(PSH>=5)PRS=PGO+"/5 "+(PGO>=3?"WIN":"TRY AGAIN")}
function DP(){var i;for(i=0;i<6;i++)T(Q[12+i],"",W);T(Q[12],"SHOT "+Math.min(PSH+1,5)+"/5",W);T(Q[13],"[LEFT] [CENTER] [RIGHT]",A);T(Q[14],PRS||"PICK A CORNER",PRS?O:G);T(Q[15],"GOALS "+PGO,G);TI="PENALTY";ST=PSH>=5?"RESET TO PLAY AGAIN":"TAP A CORNER"}
function TICK(){
 TK++;T(Q[0],CLK());
 if(S==14&&MP){PR+=3;if(PR>=100){PR=0;MI=(MI+1)%Math.max(1,GM.length)}D()}
 if(S==17&&TK%2==0)SNK();
 if(S==19&&TK%2==0)FTK();
}
function INIT(){
 var i,x,y,d;
 Q[28]=IM("bg.bin",0,0);
 Q[0]=LB(58,42,52,26);Q[1]=LB(114,42,72,26);Q[2]=LB(6,66,180,30);Q[3]=LB(6,358,180,28);
 for(i=0;i<4;i++){
  x=8+(i%2)*92;y=112+((i/2)|0)*124;
  Q[4+i]=EL(LB(x,y+54,84,40),FN(TILE,i));
  Q[32+i]=EL(IM(IC[i],x+20,y+6),FN(TILE,i));
 }
 for(i=0;i<4;i++){Q[36+i]=IM("over.bin",13,148+i*46);Q[8+i]=EL(LB(18,150+i*46,156,33),FN(ROW,i))}
 for(i=0;i<6;i++)Q[12+i]=LB(6,98+i*40,180,34);
 for(i=0;i<4;i++)Q[18+i]=LB(8,104+i*44,176,42);
 for(i=0;i<16;i++)Q[40+i]=ZN("R_67.bin",8+(i%4)*44,104+((i/4)|0)*44,FN(PADT,i));
 Q[24]=EL(LB(8,94,86,30),FN(TAB,0));Q[25]=EL(LB(98,94,86,30),FN(TAB,1));
 Q[56]=ZN("R_67.bin",20,92,FN(TAB,0));Q[57]=ZN("R_67.bin",110,92,FN(TAB,1));
 Q[29]=EL(IM("return.bin",0,0),BACK);
 Q[30]=EL(IM("reset.bin",45,402),ACT);Q[22]=EL(LB(45,408,102,48),ACT);
 Q[31]=ZN("R_67.bin",148,404,MENU);Q[23]=EL(LB(148,404,42,48),MENU);
 Q[26]=EL(LB(56,0,36,32),function(){PGR(-1)});Q[27]=EL(LB(148,0,40,32),function(){PGR(1)});
 Q[58]=ZN("R_67.bin",56,0,function(){PGR(-1)});Q[59]=ZN("R_67.bin",148,0,function(){PGR(1)});
 if(!GA)GA=[];if(!GC||!GC.length)GC=[[],[]];if(!GN||!GN.length)GN=[[],[]];
 if(!GT)GT=[];if(!GK)GK=[];if(!GM)GM=[];if(!GD)GD=[];
 d=NOW();TODAY=d?d.getFullYear()+"-"+P2(d.getMonth()+1)+"-"+P2(d.getDate()):"";
 N4();SI();FI();PI();D();
 if(typeof setInterval=="function")setInterval(TICK,500);
}
function MAIN(){try{INIT()}catch(e){try{T(Q[3]||create_label(0,0,0,180,20),"BOOT ERROR",R)}catch(x){}}}
MAIN();
