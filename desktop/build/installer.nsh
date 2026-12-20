; Enregistre Raven comme navigateur auprès de Windows (installation par utilisateur, HKCU),
; afin qu'il apparaisse dans Paramètres > Applications > Applications par défaut.

!macro customInstall
  WriteRegStr HKCU "Software\Classes\RavenHTML" "" "Document HTML Raven"
  WriteRegStr HKCU "Software\Classes\RavenHTML\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\RavenHTML\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'

  WriteRegStr HKCU "Software\Classes\RavenURL" "" "Raven URL"
  WriteRegStr HKCU "Software\Classes\RavenURL" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\RavenURL\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\RavenURL\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'

  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven" "" "Raven"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities" "ApplicationName" "Raven"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities" "ApplicationDescription" "Navigateur rapide et privé avec proxy intégré"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities" "ApplicationIcon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities\FileAssociations" ".htm" "RavenHTML"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities\FileAssociations" ".html" "RavenHTML"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities\FileAssociations" ".xhtml" "RavenHTML"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities\FileAssociations" ".pdf" "RavenHTML"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities\URLAssociations" "http" "RavenURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities\URLAssociations" "https" "RavenURL"
  WriteRegStr HKCU "Software\Clients\StartMenuInternet\Raven\Capabilities\StartMenu" "StartMenuInternet" "Raven"
  WriteRegStr HKCU "Software\RegisteredApplications" "Raven" "Software\Clients\StartMenuInternet\Raven\Capabilities"
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\RavenHTML"
  DeleteRegKey HKCU "Software\Classes\RavenURL"
  DeleteRegKey HKCU "Software\Clients\StartMenuInternet\Raven"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Raven"
!macroend
