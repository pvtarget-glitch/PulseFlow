import type {paths} from './api-types';
export type ApiPath=keyof paths;
export const client=(base:string,accessToken:string)=>async(path:ApiPath,init:RequestInit={})=>{const h=new Headers(init.headers);h.set('Authorization','Bearer '+accessToken);return fetch(new URL(path,base),{...init,headers:h,redirect:'error'});};
