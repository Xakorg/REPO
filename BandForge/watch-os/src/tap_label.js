/*
 * tap_label.js -- 5-widget hardware probe for Vela tap events.
 *
 * The stock watchface only attaches addEvent() to create_img objects. This
 * bin isolates the other case: tapping a create_label. If tapping
 * "TAP LABEL" reboots the band but the back arrow (an image) works, label
 * events are unusable on this firmware and every row must get an image
 * hitbox instead.
 */
var F=4163,E=[7];
var GA=/*BANDFORGE_GMAIL_JSON*/[],GC=/*BANDFORGE_CHAT_JSON*/[],GT=/*BANDFORGE_TASKS_JSON*/[],GN=/*BANDFORGE_NOTES_JSON*/[],GK=/*BANDFORGE_CAL_JSON*/[],GM=/*BANDFORGE_MUSIC_JSON*/[],GD=/*BANDFORGE_DRAFT_JSON*/[];
function LAB(x,y,text,color){
  var o=create_label(0,x,y,168,40);
  set_label_font(o,F);
  set_label_content_align(o,3);
  set_label_text(o,text);
  set_label_color(o,color);
  return o;
}
function INIT(){
  create_img(0,"bg.bin",0,0);
  var a=LAB(12,140,"TAP LABEL",0xFFFFFF);
  var b=LAB(12,210,"TAP LABEL 2",0x10B981);
  addEvent(a,E,function(){set_label_text(a,"LABEL TAP OK")});
  addEvent(b,E,function(){set_label_text(b,"LABEL 2 TAP OK")});
  var i=create_img(0,"return.bin",4,420);
  addEvent(i,E,function(){exit_game()});
}
try{INIT()}catch(e){}
