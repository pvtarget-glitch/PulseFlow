import tseslint from 'typescript-eslint';
export default [{ignores:['dist/**','node_modules/**','contracts/generated/**']},...tseslint.configs.recommended,{rules:{'@typescript-eslint/no-explicit-any':'error','no-console':'error','@typescript-eslint/no-unused-vars':['error',{argsIgnorePattern:'^_'}]}}];
