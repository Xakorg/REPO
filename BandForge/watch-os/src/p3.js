function D(){
 var i,a=ITEMS(),k=KD[S];
 CL();SH(0,4,1);V(Q[29],1);
 if(S==0)for(i=0;i<4;i++)set_img_src(Q[32+i],TP?IC2[i]:IC[i]);
 if(S==5){set_img_src(Q[32],"n_32.bin");set_img_src(Q[33],"n_64.bin")}
 if(S==16)for(i=0;i<4;i++)set_img_src(Q[32+i],["n_128.bin","n_2048.bin","n_256.bin","n_512.bin"][i]);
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
