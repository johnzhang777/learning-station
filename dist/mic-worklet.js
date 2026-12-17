class VoiceInput extends AudioWorkletProcessor {
  constructor(){
    super();
    this.buffer=new Float32Array(512);
    this.offset=0;
  }
  process(inputs){
    const samples=inputs[0]?.[0];
    if(!samples)return true;
    for(const value of samples){
      this.buffer[this.offset++]=value;
      if(this.offset===this.buffer.length){
        this.port.postMessage(this.buffer,[this.buffer.buffer]);
        this.buffer=new Float32Array(512);
        this.offset=0;
      }
    }
    return true;
  }
}
registerProcessor('voice-input',VoiceInput);
