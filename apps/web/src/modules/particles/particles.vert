#version 300 es
precision highp float;
in vec2 aPosition;
in vec2 aUV;
uniform vec2 uSize;
uniform vec2 uMetric;
uniform vec2 uGrid;
uniform float uPixel;
uniform float uPhase;
uniform float uDay;
uniform float uScroll;
uniform float uDown;
uniform vec4 uLayout; // article left/right, isolated view, reading
uniform vec3 uForm;
uniform vec4 uTouch;
uniform vec2 uSlip;
uniform vec4 uPulse;
uniform vec4 uEcho;
out vec2 vCoord;
out vec4 vColor;
out vec3 vStyle;
const float TAU=6.283185307;
vec2 rotatePoint(vec2 p,float a){
  float c=cos(a),s=sin(a);
  return mat2(c,s,-s,c)*p;
}
float bell(float d){return exp(-d*d);}
float unit(float n){return clamp(n,0.,1.);}
vec3 random3(float n){
  vec3 p=fract(n*vec3(.1031,.1030,.0973));
  p+=dot(p,p.yzx+33.33);
  return fract((p.xxy+p.yzz)*p.zyx);
}
float readingMask(vec2 uv) {
  // Measure both article edges independently. Leave the reading column clear
  // and fade the particles into the gutters before they reach the text.
  float inset=max(.001,uv.x<.5?uLayout.x:1.-uLayout.y);
  float outside=max(uLayout.x-uv.x,uv.x-uLayout.y);
  float margin=smoothstep(min(6./uSize.x,.22*inset),.67*inset,outside);
  float phone=1.-smoothstep(.08,.215,inset);
  float visible=margin*(1.-.35*phone)*(1.-.32*uLayout.w);
  return mix(visible,1.,uLayout.z);
}
// The impulses are positional offsets, with a propagating front and a
// smaller returning trough. Their phase uses the very same clock as motion.
vec3 impulse(vec2 point,vec4 source,float speed,float span){
  float age=uPhase-source.z;
  if(source.w<.001||age>1.95||age<0.)return vec3(0.);
  vec2 diff=(point-source.xy)*uMetric;
  float d=length(diff);
  float front=d-age*speed;
  float fall=source.w*(1.-exp(-age*32.))*exp(-age*1.98)*(1.-smoothstep(1.3,1.95,age));
  float push=bell(front/span),pull=bell((front+span*1.72)/(1.25*span));
  return vec3((push-.52*pull)*fall*diff/(.018+d),fall*(push+.42*pull));
}
void main(){
  float id=aUV.x,seed=fract(aUV.y);
  int mode=int(floor(aUV.y));
  float t=uPhase;
  float w=uForm[mode];
  vec3 rand=random3(1374.3*seed+1.3);
  float a=rand.x,b=rand.y,c=rand.z;
  float angle=TAU*a;
  float depth=.2+.8*c*c;
  float force=uTouch.z,press=uTouch.w;
  float minSize=min(uSize.x,uSize.y);
  float boost=clamp(sqrt(minSize/810.),.86,1.42);
  vec2 p;
  float size=1.,alpha=1.,star=0.,paper=0.,rotation=0.,flatness=1.;
  vec3 night,day;
  if(mode==0){
    // A quiet star field with depth-dependent parallax and slow drift.
    vec2 origin=vec2(seed,fract(b+t*(.004+.013*depth)+.036*uScroll*depth));
    p=origin*1.12-.06;
    p+=vec2(.037*sin(.23*t+angle+2.7*p.y),.014*cos(.32*t+6.*p.x+angle))/uMetric;
    float flicker=.69+.31*sin(.63*t+angle+1.6*sin(.78*t+8.*b));
    size=(.47+.94*depth+.58*pow(c,12.))*boost;
    star=smoothstep(.956,1.,c)*smoothstep(.29,.97,flicker);
    size+=star*.44;
    alpha=(.205+.735*depth)*(.57+.49*flicker);
    float hue=.52+.34*sin(seed*7.1+2.3*b)+.17*(a-.5);
    night=mix(vec3(.21,.77,1.),vec3(.71,.54,1.),unit(hue));
    night=mix(night,vec3(.94,.98,1.),.10+.55*c*c);
    day=mix(vec3(.01,.33,.62),vec3(.31,.17,.71),unit(hue));
    day=mix(day,vec3(.08,.12,.24),c*.47);
    rotation=.16*sin(.32*t+angle);
  }else if(mode==1){
    // Equal-pitch dots on a gently deformed surface. No connecting strokes.
    vec2 index=vec2(mod(id,uGrid.x),floor(id/uGrid.x));
    p=(index-1.5)/(uGrid-4.);
    vec2 local=(p-.5)*uMetric;
    float distanceL=length(local-vec2(-.36*uMetric.x,-.13+.035*uScroll));
    float distanceR=length(local-vec2(.43*uMetric.x,.23));
    float ripple=.58*sin(distanceL*13.8-t*.83)+.42*cos(distanceR*15.3-t*.67);
    float f=.5+.5*ripple;
    p+=vec2(.0055*ripple,.009*ripple+.005*sin(7.2*local.x+.5*t))/uMetric;
    size=(.81+1.10*f)*boost;
    alpha=.22+.51*f;
    night=mix(vec3(.08,.62,.79),vec3(.61,1.,.89),f);
    day=mix(vec3(.05,.24,.43),vec3(.025,.52,.46),f);
    depth=.55;
  }else{
    // Paper flake rotation changes projected area and which face is lit.
    float spin=.52+.95*c;
    float height=fract(b-t*(.024+.064*depth)+.039*uScroll*depth);
    p=vec2(seed,height)*1.18-.09;
    p.x+=(.052*sin(t*.53+angle+height*4.)+.08*cos(t*.29+height*3.))/uMetric.x;
    p.y+=.022*sin(.97*t+seed*24.);
    float face=cos(t*spin+angle);
    size=(1.04+depth*depth*3.06)*boost;
    rotation=angle+t*(.51+.6*b)+sin(1.1*t+4.7*seed);
    flatness=.17+.64*abs(face);
    alpha=(.37+.57*depth)*(.54+.46*abs(face));
    paper=1.;
    night=mix(vec3(1.,.41,.25),vec3(1.,.82,.42),seed);
    night=mix(night,vec3(1.,.945,.81),smoothstep(-.1,.96,face));
    day=mix(vec3(.77,.22,.085),vec3(.69,.43,.068),seed);
    day=mix(day,vec3(.42,.24,.08),.47*smoothstep(.13,.97,face));
  }
  vec2 d=(p-uTouch.xy)*uMetric;
  float distance=length(d);
  vec2 radial=d/(distance+.0001);
  float range=clamp(184./minSize,.181,.348);
  float lens=exp(-dot(d,d)/(range*range*(.58+.57*press)))*force;
  float touch=lens*(.58+.48*depth);
  vec2 move=vec2(0.);
  float speed=mode==1?.63:.479;
  vec3 pulse=impulse(p,uPulse,speed,.055)+impulse(p,uEcho,speed,.055)*.68;
  float grip=1.-exp(-max(t-uDown,0.)*1.4);
  if(mode==0){
    vec2 twist=rotatePoint(d,(1.58+.65*a+1.2*grip)*press*lens);
    move=mix(radial*.065*touch,twist*(1.-.81*lens)-d,press);
    move+=uSlip*touch*(.69+.30*depth)+.089*depth*pulse.xy;
    size*=1.+touch*.86+.54*pulse.z;
    alpha+=.48*touch+.43*pulse.z;
    star+=.31*touch*smoothstep(.58,1.,c);
  }else if(mode==1){
    float depression=exp(-dot(d,d)/(.46*range*range))*force;
    move=d*depression*(.52+.85*press)+pulse.xy*.051;
    move+=uSlip*.33*lens;
    size*=1.+.85*lens+1.11*pulse.z;
    alpha+=.39*lens+.66*pulse.z;
    night=mix(night,vec3(.90,1.,1.),unit(pulse.z+press*lens));
  }else{
    vec2 spin=rotatePoint(d,-press*lens*(1.55+1.16*grip));
    move=spin-d+lens*(vec2(.018,.067+.022*press)+1.22*uSlip)*(.61+depth);
    move+=.081*pulse.xy;
    rotation+=2.78*touch+9.*uSlip.x*lens;
    alpha+=.46*touch;
  }
  p+=move/uMetric;
  alpha*=readingMask(p)*smoothstep(.0,.98,w);
  size*=mix(.47,1.,sqrt(w));
  if(alpha<.018||min(min(p.x,p.y),min(1.-p.x,1.-p.y))<-.061){
    gl_Position=vec4(2.,2.,0.,1.);return;
  }
  float extent=1.32+max(.48,.89/uPixel)/size+2.18*star;
  vec2 offset=aPosition*extent;
  vec2 projected=offset;
  projected.y*=flatness;
  vCoord=offset;
  vStyle=vec3(star,paper,size*uPixel);
  vColor=vec4(mix(night,day,uDay),min(.98,alpha));
  gl_Position=vec4(2.*(p+rotatePoint(projected,rotation)*size/uSize)-1.,0.,1.);
}
