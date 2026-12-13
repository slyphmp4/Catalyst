export type VelocityProperty = {
  key:string; section:string; value:string;
  kind:"string"|"boolean"|"integer"|"readonly";
  lockedReason?:string;
};
export type VelocityPropertiesResult = {success:boolean;error?:string;revision?:string;properties?:VelocityProperty[]};
export type VelocityPropertyEdit = {key:string;value:string};
