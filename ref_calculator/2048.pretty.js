var score=0,hscore=4201,font=4163,curentVal="",bgImg,exitImg,tipImg,resetImg,opImg,overImg,winImg,scoreLabel,hsLabel;
function exitImgCb() {
  exit_game()
}
function addBtn(val) {
  try {
    if("Q"==val)try {
      curentVal=parseFloat(eval(curentVal.replaceAll("x","*")).toFixed(6)+"")+""
    }
    catch(t) {
      curentVal="ERROR"
    }
    else"P"==val?curentVal+="+":"C"==val?(curentVal="",set_label_text(scoreLabel," ")):"D"==val?1==curentVal.length?(curentVal="",set_label_text(scoreLabel," ")):curentVal.length>=1&&(curentVal=curentVal.substring(0,curentVal.length-1)):curentVal+=val;
    curentVal=deleteMuildySign(),resetValWd()
  }
  catch(t) {
    set_label_text(hsLabel,t.message)
  }
  
}
function deleteMuildySign() {
  if(curentVal&&curentVal.length>=2) {
    if(endWithSign(curentVal)&&endWithSign(curentVal.substr(0,curentVal.length-1)))return curentVal.substr(0,curentVal.length-2)+endWithSign(curentVal)
  }
  else if(curentVal&&1==curentVal.length&&endWithSign(curentVal))return"";
  return curentVal
}
function resetValWd() {
  var sign="",topStr="",downStr="";
  if(curentVal)if(endWithSign(curentVal)) {
    var substr=curentVal.substr(0,curentVal.length-1);
    if(containsSign(substr))try {
      var tmp2=parseFloat(eval(substr.replaceAll("x","*")).toFixed(6)+"")+"";
      topStr=tmp2,sign=endWithSign(curentVal),curentVal=tmp2+endWithSign(curentVal)
    }
    catch(t) {
      topStr="ERROR",curentVal="",downStr=""
    }
    else topStr=substr,downStr="",sign=endWithSign(curentVal)
  }
  else containsSign(curentVal)?(topStr=curentVal.split(containsSign(curentVal))[0],downStr=curentVal.split(containsSign(curentVal))[1],sign=containsSign(curentVal)):downStr=curentVal;
  return topStr?set_label_text(scoreLabel,topStr+""):set_label_text(scoreLabel," "),downStr?set_label_text(hsLabel,downStr+""):set_label_text(hsLabel," "),sign?(set_obj_display(tipImg),"-"==sign?set_img_src(tipImg,"n_8.bin"):"+"==sign?set_img_src(tipImg,"n_64.bin"):"x"==sign?set_img_src(tipImg,"n_512.bin"):"/"==sign?set_img_src(tipImg,"n_4.bin"):set_obj_hidden(tipImg)):set_obj_hidden(tipImg),[sign,topStr,downStr,curentVal]
}
function endWithSign(t) {
  return!!t&&(t.endsWith("+")?"+":t.endsWith("-")?"-":t.endsWith("x")?"x":!!t.endsWith("/")&&"/")
}
function containsSign(t) {
  return!!t&&(t.indexOf("+")>=0?"+":t.indexOf("-")>=0?"-":t.indexOf("x")>=0?"x":t.indexOf("/")>=0&&"/")
}
function resourceInit() {
  var t=[7];
  bgImg=create_img(0,"bg.bin",0,0),exitImg=create_img(0,"return.bin",45,6),addEvent(exitImg,t,exitImgCb),tipImg=create_img(0,"n_8.bin",141,87),set_obj_hidden(tipImg),scoreLabel=create_label(0,6,90,138,30),set_label_font(scoreLabel,font),set_label_color(scoreLabel,11184810),set_label_content_align(scoreLabel,3),set_label_text(scoreLabel," "),hsLabel=create_label(0,6,130,180,30),set_label_font(hsLabel,4163),set_label_color(hsLabel,11184810),set_label_content_align(hsLabel,3),set_label_text(hsLabel,"0");
  var e=0,n=0,a=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(a,t,function() {
    addBtn("C")
  }
  ),e++;
  var i=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(i,t,function() {
    addBtn("D")
  }
  ),e++,e++;
  var r=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(r,t,function() {
    addBtn("/")
  }
  ),e=0,n++;
  var l=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(l,t,function() {
    addBtn("7")
  }
  ),e++;
  var c=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(c,t,function() {
    addBtn("8")
  }
  ),e++;
  var d=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(d,t,function() {
    addBtn("9")
  }
  ),e++;
  var s=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(s,t,function() {
    addBtn("x")
  }
  ),e=0,n++;
  var _=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(_,t,function() {
    addBtn("4")
  }
  ),e++;
  var g=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(g,t,function() {
    addBtn("5")
  }
  ),e++;
  var u=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(u,t,function() {
    addBtn("6")
  }
  ),e++;
  var o=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(o,t,function() {
    addBtn("-")
  }
  ),e=0,n++;
  var b=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(b,t,function() {
    addBtn("1")
  }
  ),e++;
  var m=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(m,t,function() {
    addBtn("2")
  }
  ),e++;
  var v=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(v,t,function() {
    addBtn("3")
  }
  ),e++;
  var V=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(V,t,function() {
    addBtn("P")
  }
  ),e=0,n++,e++;
  var f=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(f,t,function() {
    addBtn("0")
  }
  ),e++;
  var h=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(h,t,function() {
    addBtn(".")
  }
  ),e++;
  var S=create_img(0,"R_67.bin",3+47*e,170+47*n);
  addEvent(S,t,function() {
    addBtn("Q")
  }
  )
}
function main() {
  resourceInit()
}
main();
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      