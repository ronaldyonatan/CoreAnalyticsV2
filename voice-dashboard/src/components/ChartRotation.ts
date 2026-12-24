import {createContext,useContext,useState,type Dispatch,type SetStateAction} from 'react';

export const ChartRotation=createContext<[boolean,Dispatch<SetStateAction<boolean>>]|null>(null);
export function useChartRotation(initial:()=>boolean){
  const local=useState(initial);
  return useContext(ChartRotation)??local;
}
