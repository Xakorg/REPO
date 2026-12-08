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
