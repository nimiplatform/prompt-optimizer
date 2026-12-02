import { inject, ref, type InjectionKey, type Ref } from 'vue'

export const runtimeAvailableKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('runtimeAvailable')

export function useRuntimeAvailability() {
  return inject(runtimeAvailableKey, () => ref(true), true)
}
