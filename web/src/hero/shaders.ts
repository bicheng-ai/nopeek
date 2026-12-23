// One vertex and one fragment shader for everything; uMat picks the material (0 wall, 1 bore, 2 N, 3 O, 4 blades, 5 money).
import { D, NPOLY, RH, TH } from './view.ts';

export const VS = `#version 300 es
in vec3 aP,aN;uniform mat4 uM,uLV;uniform vec4 uDef,uView;uniform vec3 uCam;uniform vec2 uZ;out vec3 vW,vN,vL;
uniform bool uDepth;
void main(){vec3 p=aP;vL=aP;
 if(uDef.w>.5){float th=atan(p.y,p.x);p.xy*=1.+uDef.x+uDef.y*cos(2.*(th-uDef.z));}
 vec4 w=uM*vec4(p,1.);vW=w.xyz;vN=mat3(uM)*aN;
 if(uDepth){gl_Position=uLV*w;return;}
 float q=1.-uCam.z*w.z;
 gl_Position=vec4((w.xy+uCam.xy*w.z)*uView.xy+uView.zw*q,uZ.x+uZ.y*w.z,q);}`;

export const FS = `#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
in vec3 vW,vN,vL;out vec4 o;
uniform bool uDepth;uniform int uMat,uTap;uniform vec3 uG,uCol,uAcc,uInk,uL,uCam;uniform vec4 uK;uniform mat4 uLV;uniform sampler2D uSh,uTx;uniform vec4 uRod[7];uniform vec2 uN,uSw;
const vec2 NP[10]=vec2[10](${NPOLY.map((p) => 'vec2(' + p.map((v) => v.toFixed(4)) + ')').join()});
float ign(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
float grain(vec2 p){p=floor(p);return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
float shadow(vec3 p,vec3 n){
 vec4 l=uLV*vec4(p+n*.012,1.);vec3 c=l.xyz*.5+.5;if(c.x<0.||c.x>1.||c.y<0.||c.y>1.)return 1.;
 float a=ign(gl_FragCoord.xy)*6.2832,b=0.,m=0.,N=float(uTap); // textureLod: implicit gradients in a loop make Direct3D unroll it, which took minutes
 for(int i=0;i<uTap/2;i++){float r=sqrt((float(i)+.5)/N*2.),t=a+float(i)*2.39996;float z=textureLod(uSh,c.xy+vec2(cos(t),sin(t))*r*.02,0.).r;if(z<c.z-.002){b+=z;m++;}}
 if(m<.5)return 1.;
 float gap=c.z-b/m,pen=clamp(gap*.2,.0012,.024),s=0.;
 for(int i=0;i<uTap;i++){float r=sqrt((float(i)+.5)/N),t=a+float(i)*2.39996;s+=textureLod(uSh,c.xy+vec2(cos(t),sin(t))*r*pen,0.).r<c.z-.0018?0.:1.;}
 return mix(s/N,1.,smoothstep(.055,.12,gap));} // what floats far from the wall stops darkening it
float nDist(vec2 p){float d=9.;for(int i=0,j=9;i<10;j=i,i++){vec2 e=NP[j]-NP[i],w=p-NP[i];d=min(d,length(w-e*clamp(dot(w,e)/dot(e,e),0.,1.)));}return d;}
float box(vec2 p,vec2 h,float b){vec2 d=smoothstep(h+b,h-b,abs(p));return d.x*d.y;}
vec3 env(vec3 d,float r){
 vec3 c=mix(uG*.07,uG*.3,smoothstep(.35,-.5,d.z));c*=mix(.4,1.2,smoothstep(-.8,.9,d.y));
 if(d.y>.02){vec2 p=d.xz/d.y;c+=vec3(1.,.98,.95)*6.*box(p-vec2(-.1,.2),vec2(1.5,.55),.12+r);}
 if(d.x>.02){vec2 p=d.yz/d.x;c+=vec3(1.)*1.5*box(p-vec2(.35,.3),vec2(1.1,.22),.1+r);}
 if(d.x<-.02){vec2 p=-d.yz/d.x;c+=vec3(1.)*2.6*box(p-vec2(-.35,.5),vec2(.8,.14),.06+r);}
 return c;}
vec3 tone(vec3 c){vec3 h=.5+.5*(1.-exp(-(c-.5)*2.8));return mix(c,h,step(.5,c));}
float soft(vec3 p,vec3 d,float b){ // one large softbox in front of the word: melts on satin faces, tightens on polished edges
 if(d.z<.12)return 0.;vec2 q=p.xy+d.xy/d.z*(5.-p.z)-uSw-uN-vec2(-.35,.85);
 return box(mat2(.94,.34,-.34,.94)*q,vec2(1.35,.42),b)*smoothstep(.12,.55,d.z);}
vec4 mirror(vec3 p,vec3 d){ // rolls of money are cylinders on the z axis, so their reflection is exact
 vec4 a=vec4(0);float D2=dot(d.xy,d.xy),best=99.;if(D2<1e-4)return a;
 for(int i=0;i<7;i++){vec4 q=uRod[i];if(q.z<=0.)continue;
  float b=dot(p.xy,d.xy),e=dot(p.xy,p.xy)-q.z*q.z;if(e<0.)continue;
  float m=abs(p.x*d.y-p.y*d.x)/sqrt(D2),t=(-b-sqrt(max(b*b-D2*e,0.)))/D2;if(t<0.||t>best)continue;
  float z=p.z+d.z*t,s=.006+.014*t,k=smoothstep(q.z+s,q.z-s,m)*smoothstep(q.y+s,q.y-s,z)*smoothstep(q.x-s,q.x+s,z);
  if(k<.01)continue;vec2 nh=(p.xy+d.xy*t)/q.z;float l=.3+.75*max(dot(nh,uL.xy),0.)+.12*nh.y,f=abs(fract((q.y-z)/${TH.toFixed(3)})-.5);
  l*=1.-.55*smoothstep(.36,.5,f);a=vec4(mix(vec3(1.,.93,.82),uAcc,q.w)*l,k);best=t;}
 return a;}
void main(){
 if(uDepth){o=vec4(1);return;}
 vec3 n=normalize(vN),V=normalize(vec3(-uCam.x,-uCam.y,1.)/uCam.z-vW);
 vec3 alb=uCol,emi=vec3(0);float rough=.18,f0=.05;
 float rr=length(vL.xy);
 if(uMat==0){ // wall: lit, it is exactly the page colour
  if(length(vW.xy)<${(RH + 0.03).toFixed(3)})discard;
  float s=shadow(vW,vec3(0,0,1)),e1=nDist(vW.xy-uN),e2=max(length(vW.xy)-1.,0.);
  s*=1.-.42*exp(-e1*8.)-.42*exp(-e2*8.);vec3 c=mix(uG*vec3(.2,.22,.17),uG,s);
  o=vec4(pow(c,vec3(1./2.2))+(ign(gl_FragCoord.xy)-.5)/255.,1);return;}
 if(uMat==1){ // bore behind the gate
  float dz=clamp((-${D.toFixed(2)}-vW.z)/3.,0.,1.);
  vec3 c=mix(uG*.62,uG*vec3(.05,.1,.12),pow(dz,.6));c*=.82+.3*dot(-normalize(vec3(vW.xy,0)),normalize(vec3(.4,.8,0)));
  o=vec4(pow(c,vec3(1./2.2))+(ign(gl_FragCoord.xy)-.5)/200.,1);return;}
 bool dial=uMat==3&&n.z>.98,flatN=uMat==2&&n.z>.98;
 if(dial){ // 90 engraved ticks, one per second of hold, numbered like a watch bezel
  float a=atan(vL.x,vL.y)/6.28318;a=fract(a+1.);float i=floor(a*90.),f=abs(fract(a*90.)-.5),big=step(mod(i,15.),.5);
  float w=fwidth(rr)*1.2,band=smoothstep(w,0.,abs(rr-.888)-.034),t=band*smoothstep(.21,.21-fwidth(f)*1.3,f);
  float on=step(i+.5,uK.x);alb=mix(alb,alb*.3,t);
  emi=mix(uAcc,vec3(1.,.95,.86)*.85,uK.y)*t*on;
  float g=texture(uTx,vL.xy*.5+.5).r;alb=mix(alb,uK.w>.5?vec3(.5,.53,.48):alb*.3,g);emi+=alb*g*.25*uK.w;}
 if(uMat==3)emi+=vec3(1.,.95,.84)*.85*uK.z*smoothstep(.055,.0,abs(rr-${RH.toFixed(3)}-.012))*smoothstep(-.12,0.,vL.z);
 if(uMat==5&&n.z>.6&&uK.z>.5){ // stamped face, with the engraved rosette of a banknote round the rim
  vec2 q=vL.xy/uK.y;float c=cos(uK.w),s=sin(uK.w);q=mat2(c,-s,s,c)*q;
  vec2 uv=q*.5+.5;vec4 x=texture(uTx,uv);
  float e=.004;vec2 g=vec2(texture(uTx,uv+vec2(e,0)).g-texture(uTx,uv-vec2(e,0)).g,texture(uTx,uv+vec2(0,e)).g-texture(uTx,uv-vec2(0,e)).g);
  if(uK.z<1.5){float r=length(q),th=atan(q.y,q.x),fr=fwidth(r)*30.;
   float w1=abs(sin((r+.022*sin(th*18.))*94.)),w2=abs(sin((r-.022*sin(th*18.))*94.));
   float ln=max(smoothstep(.3,.0,w1),smoothstep(.3,.0,w2))*smoothstep(.665,.68,r)*smoothstep(.835,.82,r)*smoothstep(.9,.3,fr);
   alb*=1.-.42*ln;}
  n=normalize(n+vec3(g*.9,0));alb=mix(alb,uInk,x.r);}
 if(uMat==5&&abs(n.z)<.5){float t=atan(vL.y,vL.x)*floor(uK.y*190.+12.),w=1.-smoothstep(.5,1.6,fwidth(t)/2.);n=normalize(n+vec3(-n.y,n.x,0)*sin(t)*.55*w);alb*=1.-.16*w*(.5+.5*cos(t));}
 vec2 sway=uCam.xy*4.-uSw*.8; // highlights roll as the eye moves
 if(uMat==4&&n.z>.9){vec2 bd=normalize(n.xy);vec3 T=normalize(vec3(vec2(-vL.y,vL.x)*1.5+bd*.75,-.1)),h=normalize(V+normalize(vec3(-.25,1.,.55)));
  float k=dot(T,h),g=dot(vL.xy,vec2(bd.y,-bd.x)),w=1.-smoothstep(.6,2.,fwidth(g)*520.);emi+=mix(vec3(1),uG,.25)*.34*pow(max(1.-k*k,0.),9.)*(1.-.12*w*(.5+.5*sin(g*520.)));}
 float ao=1.;
 if(uMat==2||uMat==3)ao=mix(.35,1.,smoothstep(-.46,-.1,vW.z));
 if(dial){vec2 u=vL.xy/rr,h1=normalize(vec2(-.45,1.)+sway),h2=normalize(vec2(1.,.12)+sway); // turned metal: light fans out from the centre
  float a=dot(u,h1),b=dot(u,h2),w=1.-smoothstep(.6,2.2,fwidth(rr)*640.);
  emi+=vec3(.86,1.,.93)*(.22*pow(abs(a),7.)*(a>0.?1.:.42)+.05*pow(abs(b),22.))*(1.-.16*w*(.5+.5*sin(rr*640.)));}
 if(flatN)emi+=vec3(.86,1.,.93)*.15*soft(vW,reflect(-V,vec3(0,0,1)),.72)*(.9+.2*grain(vW.xy*300.))+vec3(.0016,.0045,.003)*grain(vW.xy*300.+7.)+mix(vec3(1),uG,.6)*.035*exp(-dot(vW.xy-uN-vec2(1.05,-1.25),vW.xy-uN-vec2(1.05,-1.25))*1.1);
 float s=shadow(vW,n),nl=max(dot(n,uL),0.);
 float amb=.42+.2*n.y+.1*n.z;
 vec3 c=alb*(vec3(amb)*mix(vec3(1),uG*1.5,.22)+.78*nl*s);
 c+=alb*uG*(uMat==5?.07:.2)*max(-n.z*.6-n.y*.5+.1,0.);
 vec3 R=reflect(-V,n),H=normalize(V+uL);
 float F=f0+(1.-f0)*pow(1.-max(dot(n,V),0.),5.);
 if(uMat==2||uMat==3)F=min(F,.16); // satin never flares at the rim
 c+=env(R,rough)*F*mix(.55,1.,s)*(uMat==5?mix(vec3(1),alb,.8):vec3(1));c*=ao;
 if((uMat==2||uMat==3)&&n.z<.98&&n.z>.05)c+=vec3(.9,1.,.95)*soft(vW,R,.2)*(uMat==3&&rr<.68?.14:.7)+uG*.16*max(-n.y*.8-n.x*.3,0.)*(1.-n.z); // polished edge, lit green from below
 if(uMat==5)c+=mix(vec3(1),alb,.5)*soft(vW,R,.5)*.05;
 if(dial||uMat==4){vec4 m=mirror(vW,R);c=mix(c,c*.4+m.rgb*.5,m.a*.85);
  vec4 q=uRod[0];if(uMat==4)c+=mix(vec3(1),uAcc,q.w)*.16*q.w*exp(-max(length(vW.xy)-q.z,0.)*7.);}
 c+=vec3(1.,.96,.9)*pow(max(dot(n,H),0.),90.)*.5*s*(flatN||dial?.15:1.);
 c+=emi;
 if(vW.z<-.5)c=mix(c,uG*vec3(.06,.12,.14),smoothstep(-.4,-2.6,vW.z)); // swallowed by the bore
 o=vec4(pow(tone(c),vec3(1./2.2))+(ign(gl_FragCoord.xy)-.5)/255.,1);}`;
