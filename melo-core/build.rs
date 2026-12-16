fn main() {
    println!("cargo:rerun-if-changed=src/lib.rs");

    csbindgen::Builder::default()
        .input_extern_file("src/lib.rs")
        .csharp_dll_name("melo_core")
        .csharp_namespace("Melo.App.Interop")
        .csharp_class_name("NativeMethods")
        .csharp_class_accessibility("internal")
        .csharp_use_function_pointer(false)
        .generate_csharp_file("../Melo.App/Interop/NativeMethods.g.cs")
        .expect("Failed to generate C# bindings via csbindgen");
}
