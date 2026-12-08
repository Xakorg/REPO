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
